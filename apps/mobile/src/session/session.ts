import type { ScoringStore } from '@ss/scoring';
import {
  ApiError,
  createApiClient,
  type ApiClient,
  type Me,
  type OrgWithRoles,
  type TokenPair,
} from '@ss/sdk';
import { limitedFetch, noAnswer } from '@/api/http';
import type { KeyValue } from '@/db/key-value';
import { createTokenStore, isPair, toTokens, type Tokens } from './tokens';

/** Matches that nobody touched for longer are forgotten. */
const KEEP_DAYS = 14;
/** For `purge`: everything, also what a clock that was set back since then calls the future. */
const KEEP_NOTHING = -3650;

/** Somebody's session ended without them asking for it. */
export interface Expired {
  userId: string;
  /** Their actions that were still on the phone. */
  unsent: number;
}

export interface SessionState {
  user: Me | null;
  orgs: OrgWithRoles[];
  /**
   * Kept until that user signs in again. When another user does, it is kept only if something
   * of the first one is unsent.
   */
  expired: Expired | null;
  /** The phone would not show the saved tokens. `restore` tries again. */
  unreadable: boolean;
}

export interface Session {
  /** Signed in as the user, with tokens renewed when needed. */
  api: ApiClient;
  state(): SessionState;
  subscribe(listener: () => void): () => void;
  /** Reads what the phone remembers. Needs no connection. Rejects when the database fails. */
  restore(): Promise<void>;
  /**
   * Rejects with an ApiError, whose message is an i18n key; with another error when the phone
   * could not save it. Takes the place of whoever is signed in.
   */
  signIn(email: string, password: string): Promise<void>;
  /**
   * Signs out on this phone at once. Unsent actions stay: ask about them first. Rejects when
   * something could not be deleted; the user is signed out then too.
   */
  end(): Promise<void>;
  /**
   * Asks the server for the user and the organisations; without an answer nothing changes.
   * Never rejects.
   */
  refreshProfile(): Promise<void>;
  /** A token that is valid for a minute at least; null when signed out. Rejects without an answer. */
  accessToken(): Promise<string | null>;
  /** The token to use instead of one that the API refused; null when signed out. */
  renew(refused: string): Promise<string | null>;
  retrySaving(): void;
}

interface Profile {
  user: Me;
  orgs: OrgWithRoles[];
}

const SIGNED_OUT: SessionState = { user: null, orgs: [], expired: null, unreadable: false };

/** Runs every step, also after one failed; then rejects with the first failure. */
async function all(...steps: (() => Promise<unknown>)[]): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) await step().catch((err: unknown) => failures.push(err));
  if (failures.length > 0) throw failures[0];
}

export function createSession(deps: {
  store: ScoringStore;
  kv: KeyValue;
  baseUrl: string;
}): Session {
  const { store, kv, baseUrl } = deps;
  const saved = createTokenStore();
  const listeners = new Set<() => void>();
  let state = SIGNED_OUT;
  let tokens: Tokens | null = null;
  let renewing: Promise<string | null> | null = null;
  /** How often somebody signed out. */
  let exits = 0;

  /**
   * What changes who is signed in runs one after another, or a slow step of one would undo
   * another. Only for work on the phone: nothing in it may wait for the server.
   */
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(task: () => Promise<T>): Promise<T> {
    const result = last.then(task);
    last = result.catch(() => undefined);
    return result;
  }

  function setState(next: SessionState): void {
    state = next;
    for (const listener of listeners) listener();
  }

  /** For the routes that need no session, or with a token that is not the session's yet. */
  const clientWith = (token: string | null) =>
    createApiClient({ baseUrl, getAccessToken: () => token, fetch: limitedFetch() });

  async function loadProfile(api: ApiClient): Promise<Profile> {
    const [user, orgs] = await Promise.all([api.auth.me(), api.orgs.list()]);
    if (typeof user?.id !== 'string' || !Array.isArray(orgs)) throw noAnswer();
    return { user, orgs };
  }

  /** Forgets who is signed in, but not what they logged. */
  async function forget(expired: Expired | null): Promise<void> {
    tokens = null;
    setState({ ...SIGNED_OUT, expired });
    await saved.save(null);
    await all(
      () => kv.remove('profile', 'matches', 'expired'),
      async () => expired && kv.set('expired', expired),
    );
  }

  /** As `forget`, and the matches too: squads hold children's names. What is unsent stays. */
  async function leave(
    user: Me | null,
    old: Tokens | null,
    expired: Expired | null,
  ): Promise<void> {
    await all(
      () => forget(expired),
      async () => user && store.purge(user.id, KEEP_NOTHING),
      async () => old && tellServer(old),
    );
  }

  /** Ends the session on the server, if it can be reached. */
  function tellServer({ refreshToken }: TokenPair): void {
    clientWith(null)
      .auth.logout(refreshToken)
      .catch(() => {});
  }

  /** Not knowing how many must not keep a dead session alive. */
  const unsentOf = (userId: string) => store.unsentCount(userId).catch(() => 0);

  /**
   * One at a time for the whole app: the API takes a refresh token once, so of two at the same
   * time one would end up with a dead one. After a lost answer the same token is right again.
   */
  function refresh(): Promise<string | null> {
    renewing ??= doRefresh().finally(() => {
      renewing = null;
    });
    return renewing;
  }

  async function doRefresh(): Promise<string | null> {
    const old = tokens;
    if (!old) return null;
    const askedAt = Date.now();
    let pair: unknown;
    try {
      pair = await clientWith(null).auth.refresh(old.refreshToken);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) throw err;
      await inTurn(() => expire(old));
      return null;
    }
    if (!isPair(pair)) throw noAnswer();
    if (tokens !== old) return null;
    const fresh = toTokens(pair, askedAt);
    await saved.save(fresh);
    // Whoever signed out meanwhile has also had the tokens deleted, after they were saved.
    if (tokens !== old) return null;
    tokens = fresh;
    return fresh.accessToken;
  }

  /** Whose tokens the phone would not show. */
  const unreadableUser = async (): Promise<Me | null> =>
    (await kv.get<Profile>('profile').catch(() => null))?.user ?? null;

  /** What to say after this user's session ended by itself, when `before` was said until now. */
  async function noticeFor(userId: string, before: Expired | null): Promise<Expired> {
    const unsent = await unsentOf(userId);
    // Somebody else's work that waits on this phone matters more than nothing.
    const keep = unsent === 0 && before && before.userId !== userId && before.unsent > 0;
    return keep ? before : { userId, unsent };
  }

  /** The server ended the session that had these tokens. */
  async function expire(old: Tokens): Promise<void> {
    const { user } = state;
    if (tokens !== old || !user) return;
    const expired = await noticeFor(user.id, state.expired);
    // Signed out meanwhile: then there is nothing to say.
    if (tokens === old) await forget(expired);
  }

  async function restore(): Promise<void> {
    if (tokens) return;
    // Whoever they belong to. If it fails, the next start tries again.
    await store.purge(null, KEEP_DAYS).catch(() => {});
    const [profile, expired] = await Promise.all([
      kv.get<Profile>('profile'),
      kv.get<Expired>('expired'),
    ]);
    let found: Tokens | null;
    try {
      found = await saved.read();
    } catch {
      // Unreadable now is not gone: keep all.
      setState({ ...SIGNED_OUT, expired, unreadable: true });
      return;
    }
    if (profile && found) {
      tokens = found;
      setState({ ...profile, expired, unreadable: false });
    } else if (profile) {
      // The phone lost the tokens, as when its lock is reset.
      await forget(await noticeFor(profile.user.id, expired));
    } else {
      // An iPhone keeps SecureStore when the app is deleted: such tokens are nobody's.
      await forget(expired);
    }
  }

  /** Makes this the session. `exitsBefore`: `exits` when that was asked for. */
  async function enter(
    pair: TokenPair,
    profile: Profile,
    askedAt: number,
    exitsBefore: number,
  ): Promise<void> {
    const { id } = profile.user;
    const before = state.user ?? (state.unreadable ? await unreadableUser() : null);
    let { expired } = state;
    if (before && before.id !== id) {
      const unsent = await unsentOf(before.id);
      if (unsent > 0) expired = { userId: before.id, unsent };
    }
    if (expired && (expired.userId === id || expired.unsent === 0)) expired = null;
    // What cannot be deleted now is replaced below, or deleted at a later start.
    if (before && before.id !== id) await leave(before, tokens, expired).catch(() => {});
    else if (tokens) tellServer(tokens);
    // From here on a refresh for the old tokens saves nothing more.
    tokens = null;
    const fresh = toTokens(pair, askedAt);
    await saved.save(fresh);
    try {
      await kv.set('profile', profile);
      if (expired) await kv.set('expired', expired);
      else await kv.remove('expired');
    } catch (err) {
      tellServer(pair);
      await forget(expired).catch(() => {});
      throw err;
    }
    if (exits !== exitsBefore) {
      // Signed out meanwhile, which deletes what was saved here when its turn comes.
      tellServer(pair);
      return;
    }
    tokens = fresh;
    setState({ ...profile, expired, unreadable: false });
  }

  async function accessToken(): Promise<string | null> {
    void saved.retry();
    if (!tokens) return null;
    const { renewAt } = tokens;
    return renewAt !== null && Date.now() >= renewAt ? refresh() : tokens.accessToken;
  }

  const api = createApiClient({
    baseUrl,
    getAccessToken: accessToken,
    onRefresh: refresh,
    fetch: limitedFetch(),
  });

  const session: Session = {
    api,
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    restore: () => inTurn(restore),

    async signIn(email, password) {
      const askedAt = Date.now();
      const pair: unknown = await clientWith(null).auth.login({ email, password });
      if (!isPair(pair)) throw noAnswer();
      let profile: Profile;
      try {
        profile = await loadProfile(clientWith(pair.accessToken));
      } catch (err) {
        tellServer(pair);
        throw err;
      }
      const before = exits;
      await inTurn(() => enter(pair, profile, askedAt, before));
    },

    async end() {
      const { user, expired } = state;
      const old = tokens;
      exits += 1;
      // At once for the user; what has to be deleted waits for its turn.
      tokens = null;
      setState({ ...SIGNED_OUT, expired });
      await inTurn(() => leave(user, old, expired));
    },

    async refreshProfile() {
      const before = tokens && state.user?.id;
      if (!before) return;
      let profile: Profile;
      try {
        profile = await loadProfile(api);
      } catch {
        return;
      }
      if (state.user?.id !== before || profile.user.id !== before) return;
      // Not saved is no harm: it is asked for again at every start.
      await kv.set('profile', profile).catch(() => {});
      // Whoever signed out meanwhile has also had it deleted, after it was saved.
      if (state.user?.id === before) setState({ ...state, ...profile });
    },

    accessToken,
    renew: async (refused) =>
      tokens && tokens.accessToken !== refused ? tokens.accessToken : refresh(),
    retrySaving: () => void saved.retry(),
  };
  return session;
}
