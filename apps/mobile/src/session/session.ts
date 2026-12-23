import type { ScoringStore } from '@ss/scoring';
import { ApiError, createApiClient, type ApiClient, type Me, type OrgWithRoles } from '@ss/sdk';
import { limitedFetch, noAnswer } from '@/api/http';
import type { KeyValue } from '@/db/key-value';
import { createTokenStore, isPair, toTokens, type Tokens } from './tokens';

/** Matches that nobody touched for longer are forgotten. */
const KEEP_DAYS = 14;
/** For `purge`: everything, also what a clock that was set back since then calls the future. */
const KEEP_NOTHING = -3650;

export interface SessionState {
  user: Me | null;
  orgs: OrgWithRoles[];
  /** Set when the server ended the session, until the next sign-in or sign-out. */
  expired: { unsent: number } | null;
}

export interface Session {
  /** Signed in as the user, with tokens renewed when needed. */
  api: ApiClient;
  state(): SessionState;
  subscribe(listener: () => void): () => void;
  /** Reads what the phone remembers. Needs no connection. */
  restore(): Promise<void>;
  /** Rejects with an ApiError, whose message is an i18n key. */
  signIn(email: string, password: string): Promise<void>;
  /** Signs out on this phone at once. Unsent actions stay: ask about them first. */
  end(): Promise<void>;
  /** Asks the server for the user and the organisations; without an answer nothing changes. */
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

const SIGNED_OUT: SessionState = { user: null, orgs: [], expired: null };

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

  /** Forgets the user, but not what they logged. */
  async function forget(next: SessionState): Promise<void> {
    tokens = null;
    setState(next);
    await saved.save(null);
    await kv.remove('profile', 'matches', 'expired');
  }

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
      if (tokens === old) await expire();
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

  /** The server ended the session. */
  async function expire(): Promise<void> {
    const unsent = state.user ? await store.unsentCount(state.user.id) : 0;
    await forget({ ...SIGNED_OUT, expired: { unsent } });
    await kv.set('expired', { unsent });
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

    async restore() {
      const [profile, expired] = await Promise.all([
        kv.get<Profile>('profile'),
        kv.get<{ unsent: number }>('expired'),
      ]);
      let found: Tokens | null;
      try {
        found = await saved.read();
      } catch {
        // Unreadable now is not gone: keep all for the next start.
        return;
      }
      if (!profile || !isPair(found)) {
        // An iPhone keeps SecureStore when the app is deleted: such tokens are nobody's.
        await forget({ ...SIGNED_OUT, expired });
        if (expired) await kv.set('expired', expired);
        return;
      }
      tokens = found;
      setState({ ...profile, expired: null });
      await store.purge(profile.user.id, KEEP_DAYS);
    },

    async signIn(email, password) {
      const askedAt = Date.now();
      const pair: unknown = await clientWith(null).auth.login({ email, password });
      if (!isPair(pair)) throw noAnswer();
      let profile: Profile;
      try {
        profile = await loadProfile(clientWith(pair.accessToken));
      } catch (err) {
        clientWith(null)
          .auth.logout(pair.refreshToken)
          .catch(() => {});
        throw err;
      }
      const fresh = toTokens(pair, askedAt);
      await saved.save(fresh);
      await kv.set('profile', profile);
      await kv.remove('expired');
      tokens = fresh;
      setState({ ...profile, expired: null });
    },

    async end() {
      const { user } = state;
      const old = tokens;
      await forget(SIGNED_OUT);
      // Squads hold children's names. A match with something unsent stays.
      if (user) await store.purge(user.id, KEEP_NOTHING);
      if (old) {
        clientWith(null)
          .auth.logout(old.refreshToken)
          .catch(() => {});
      }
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
      await kv.set('profile', profile);
      if (state.user?.id === before) setState({ ...profile, expired: null });
      else await kv.remove('profile');
    },

    accessToken,
    renew: async (refused) =>
      tokens && tokens.accessToken !== refused ? tokens.accessToken : refresh(),
    retrySaving: () => void saved.retry(),
  };
  return session;
}
