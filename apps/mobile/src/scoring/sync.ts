import { syncMatch, type ScoringStore, type SyncOutcome } from '@ss/scoring';
import {
  ApiError,
  createApiClient,
  type JoinResult,
  type MatchPart,
  type RefereeSignInput,
  type ScoringState,
  type SideKey,
  type SignInput,
} from '@ss/sdk';
import { limitedFetch, noAnswer } from '@/api/http';
import type { Session } from '@/session/session';
import { eachLimited } from './limited';

/** For one attempt to send a match, renewing the tokens included. */
export const SYNC_MS = 20_000;
/** After the server said that there were too many requests. */
const BUSY_MS = 60_000;
/** Many phones get their connection back, or the same refusal, in the same moment. */
const SPREAD_MS = 3000;
/** In whole milliseconds, as timers count: a fraction more would make one fire too early. */
export const spread = (): number => Math.floor(Math.random() * SPREAD_MS);

/** What became of asking whether a match has changed. The newer state is saved then. */
export type Followed = 'heard' | 'unanswered' | 'forbidden';
/** What became of a signature. `refused`: the i18n key of the reason; nothing is signed then. */
export type Signed = 'signed' | 'unanswered' | { refused: string };
/**
 * What became of a match code. `refused`: the i18n key of the reason, and for too many attempts
 * how many seconds to wait, if known. `broken`: the server answered that it has a problem.
 */
export type Joined =
  JoinResult | 'unanswered' | 'broken' | { refused: string; retryAfter?: number };

export interface ScoringSync {
  readonly deviceId: string;
  /**
   * The matches in which something that the user did to the clock was dropped, because another
   * phone runs it, until they were told. Also those that were not open then.
   */
  readonly clockLost: Set<string>;
  /**
   * Asks for the state of the match unless it is still at this revision. Rejects never: what
   * the phone could not save comes with the next question.
   */
  follow(orgId: string, fixtureId: string, revision: number): Promise<Followed>;
  /**
   * Signs the match for a team, once: it is never sent again by itself. Without an answer it
   * may have arrived. Rejects never.
   */
  sign(orgId: string, fixtureId: string, input: SignInput): Promise<Signed>;
  /** The same for the referee, whose name was typed here. */
  refereeSign(orgId: string, fixtureId: string, input: RefereeSignInput): Promise<Signed>;
  /**
   * Joins the match of a code. The match list and a phone without a signal soon have it too.
   * Rejects never. Without an answer it may have worked: joining twice changes nothing.
   */
  join(code: string): Promise<Joined>;
  /**
   * Sends what the signed-in user logged for the match. `take`: only what they asked for.
   * `join`: sides to get if nobody has them; see `syncMatch`.
   * Ends early, as `offline`, when `signal` does, and as `signedOut` when the user changes.
   * Rejects only when the phone's database fails.
   */
  sync(
    fixtureId: string,
    options?: { take?: readonly MatchPart[]; join?: readonly SideKey[]; signal?: AbortSignal },
  ): Promise<SyncOutcome>;
  /**
   * Sends every match that has something to send, until one gets no answer: then the others
   * would not either. `left`: actions still unsent; `blocked`: what stood in the way first.
   */
  syncAll(signal?: AbortSignal): Promise<{ left: number; blocked: SyncOutcome | null }>;
  /**
   * The same without the matches in `skip`, which is asked again right before each one.
   * `onStuck`: matches that the server does not take from this phone or this user, as it is.
   * `unanswered` when something got no answer, so that it is worth trying again soon; otherwise
   * `held` when something waits until an admin reinstates its match.
   */
  syncWaiting(options: {
    signal: AbortSignal;
    skip: (fixtureId: string) => boolean;
    onStuck: (fixtureId: string) => void;
  }): Promise<'unanswered' | 'held' | null>;
  /** How long to leave the server alone, in milliseconds, because it has too many requests. */
  pause(): number;
  /** Tells whenever the server has answered for something that waited, or a match was joined. */
  onAnswer(listener: () => void): () => void;
  /**
   * Fetches the match and keeps it for use without a connection. Rejects with an ApiError, or
   * with another error when the phone could not save it.
   */
  savePack(orgId: string, fixtureId: string): Promise<void>;
}

const aborted = (signal?: AbortSignal): Promise<'offline'> =>
  new Promise((resolve) => {
    if (signal?.aborted) resolve('offline');
    signal?.addEventListener('abort', () => resolve('offline'));
  });

export function createScoringSync(deps: {
  session: Session;
  store: ScoringStore;
  baseUrl: string;
  deviceId: string;
}): ScoringSync {
  const { session, baseUrl, deviceId } = deps;
  const userId = () => session.state().user?.id ?? null;
  const answered = new Set<() => void>();
  const clockLost = new Set<string>();
  let busyUntil = 0;
  const isBusy = (): void => {
    busyUntil = Date.now() + BUSY_MS + spread();
  };

  /** Signing out deletes the squads. An answer that comes later must not bring them back. */
  const store: ScoringStore = {
    ...deps.store,
    savePack: async (user, ...rest) => {
      if (userId() !== user) return;
      const [, pack] = rest;
      const { id } = pack.fixture;
      const before = await deps.store.pack(id, user);
      const chosen = await deps.store.sides(user, id);
      await deps.store.savePack(user, ...rest);
      // Whoever lost a team does not become its stand-in without having chosen to.
      const lost = (side: SideKey) =>
        before?.mySides.includes(side) && !pack.mySides.includes(side);
      if (!chosen?.some(lost)) return;
      await deps.store.setSides(
        user,
        id,
        chosen.filter((side) => !lost(side)),
      );
    },
    settle: async (...args) => {
      await deps.store.settle(...args);
      for (const tell of answered) tell();
    },
  };

  /** Ends the attempts under way, each with what to call its end. */
  const attempts = new Set<(outcome: SyncOutcome) => void>();
  let user = userId();
  session.subscribe(() => {
    if (userId() === user) return;
    user = userId();
    clockLost.clear();
    for (const end of attempts) end('signedOut');
  });

  async function sync(
    fixtureId: string,
    { take = [], join = [], signal }: Parameters<ScoringSync['sync']>[1] = {},
  ): Promise<SyncOutcome> {
    const user = userId();
    if (user === null) return 'signedOut';
    const limit = new AbortController();
    const ask = limitedFetch(limit.signal);

    /**
     * `syncMatch` stamps what it sends before it asks for a token, and the server dates every
     * action by that stamp. So the token is ready before, and a refused one ends the attempt
     * instead of being renewed in the middle of it.
     */
    const attempt = (token: string): Promise<SyncOutcome> =>
      syncMatch({
        store,
        api: createApiClient({
          baseUrl,
          getAccessToken: () => token,
          fetch: async (...request) => {
            const answer = await ask(...request);
            if (answer.status === 429) isBusy();
            return answer;
          },
        }),
        deviceId,
        fixtureId,
        userId: user,
        take,
        join,
        now: Date.now,
      });
    /** Null when it is no longer this user who is signed in. */
    const usable = async (token: Promise<string | null>) => {
      const found = await token;
      return userId() === user ? found : null;
    };
    const run = async (): Promise<SyncOutcome> => {
      let token: string | null;
      try {
        token = await usable(session.accessToken());
      } catch {
        return 'offline';
      }
      if (token === null) return 'signedOut';
      const outcome = await attempt(token);
      if (outcome !== 'signedOut') return outcome;
      try {
        token = await usable(session.renew(token));
      } catch {
        return 'offline';
      }
      return token === null ? 'signedOut' : attempt(token);
    };

    let end = (_: SyncOutcome): void => {};
    const ended = new Promise<SyncOutcome>((resolve) => {
      end = (outcome) => {
        limit.abort();
        resolve(outcome);
      };
    });
    const stop = () => end('offline');
    const timer = setTimeout(stop, SYNC_MS);
    signal?.addEventListener('abort', stop);
    attempts.add(end);
    try {
      if (signal?.aborted) return 'offline';
      const outcome = await Promise.race([ended, run()]);
      if (typeof outcome === 'object' && outcome.taken.includes('clock')) clockLost.add(fixtureId);
      return outcome;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      attempts.delete(end);
    }
  }

  /** The user's matches with something to send. */
  async function waiting(of: string): Promise<string[]> {
    const found: string[] = [];
    for (const { fixture } of await store.packs(of)) {
      if ((await store.pending(fixture.id, of)).length > 0) found.push(fixture.id);
    }
    return found;
  }

  /**
   * The matches that got no answer when they were last tried, the longest ago first. They come
   * after the others and in this order: those that the server cannot answer must not stand in
   * the way of the rest, also when all of them failed once.
   */
  const late = new Set<string>();

  /** Sends these matches of the user, until one gets no answer. Tells what became of each. */
  async function syncEach(
    of: string,
    matches: string[],
    signal: AbortSignal | undefined,
    /** False: not this one now. */
    wanted: (fixtureId: string) => boolean,
    tell: (outcome: SyncOutcome, fixtureId?: string) => void,
  ): Promise<void> {
    if (matches.length === 0) return;
    // Once for all of them. Not waiting for it must not end it: its answer would be lost.
    const token = await Promise.race([
      session.accessToken().catch(() => 'offline' as const),
      aborted(signal),
    ]);
    if (token === 'offline') return tell('offline');
    if (token === null) return tell('signedOut');
    let going = true;
    const failed = [...late];
    // Those that did not fail are at -1.
    matches.sort((a, b) => failed.indexOf(a) - failed.indexOf(b));
    await eachLimited(matches, 3, async (fixtureId) => {
      if (!going || signal?.aborted || userId() !== of || !wanted(fixtureId)) return;
      const outcome = await sync(fixtureId, { signal });
      if (outcome === 'offline' || outcome === 'signedOut') going = false;
      late.delete(fixtureId);
      if (outcome === 'offline') late.add(fixtureId);
      tell(outcome, fixtureId);
    });
  }

  /** One request that signs. The state that it answers with is kept. */
  async function signing(fixtureId: string, request: () => Promise<ScoringState>): Promise<Signed> {
    const user = userId();
    try {
      // First, so that the times are those of the request alone.
      await session.accessToken();
      const sentAt = Date.now();
      const state = await request();
      const receivedAt = Date.now();
      if (state?.revision === undefined || user === null || userId() !== user) {
        return 'unanswered';
      }
      await deps.store.settle(fixtureId, [], state, { sentAt, receivedAt });
      return 'signed';
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 429) isBusy();
      const isRefused = [400, 403, 404, 409].includes(status);
      return isRefused ? { refused: (err as ApiError).message } : 'unanswered';
    }
  }

  return {
    deviceId,
    clockLost,
    sync,

    async follow(orgId, fixtureId, revision) {
      const user = userId();
      try {
        // First, so that the times are those of the request alone.
        await session.accessToken();
        const sentAt = Date.now();
        const answer = await session.api.scoring.state(orgId, fixtureId, revision);
        const receivedAt = Date.now();
        // The sign-in page of a public network also arrives as a success.
        if (answer?.state === undefined || user === null || userId() !== user) return 'unanswered';
        if (answer.state) {
          await deps.store.settle(fixtureId, [], answer.state, { sentAt, receivedAt });
        }
        return 'heard';
      } catch (err) {
        const status = err instanceof ApiError ? err.status : null;
        if (status === 429) isBusy();
        return status === 403 || status === 404 ? 'forbidden' : 'unanswered';
      }
    },

    sign: (orgId, fixtureId, input) =>
      signing(fixtureId, () => session.api.scoring.sign(orgId, fixtureId, input)),
    refereeSign: (orgId, fixtureId, input) =>
      signing(fixtureId, () => session.api.scoring.refereeSign(orgId, fixtureId, input)),

    async join(code) {
      const user = userId();
      try {
        const joined = await session.api.scoring.join(code);
        if (typeof joined?.fixtureId !== 'string' || userId() !== user) return 'unanswered';
        for (const tell of answered) tell();
        return joined;
      } catch (err) {
        // Too many of these is about codes alone, and does not hold up what is recorded.
        if (!(err instanceof ApiError)) return 'unanswered';
        if (err.status >= 500) return 'broken';
        const isRefused = [400, 404, 409, 429].includes(err.status);
        return isRefused ? { refused: err.message, retryAfter: err.retryAfter } : 'unanswered';
      }
    },

    async syncAll(signal) {
      const user = userId();
      if (user === null) return { left: 0, blocked: 'signedOut' };
      let blocked: SyncOutcome | null = null;
      await syncEach(
        user,
        await waiting(user),
        signal,
        () => true,
        (outcome) => {
          if (outcome !== 'synced') blocked ??= outcome;
        },
      );
      return { left: await store.unsentCount(user), blocked };
    },

    async syncWaiting({ signal, skip, onStuck }) {
      const user = userId();
      // Most of the time there is nothing, and reading every match is a lot of work.
      if (user === null || (await store.unsentCount(user)) === 0) return null;
      const matches = (await waiting(user)).filter((id) => !skip(id));
      let left: 'unanswered' | 'held' | null = null;
      await syncEach(
        user,
        matches,
        signal,
        (id) => !skip(id),
        (outcome, fixtureId) => {
          if (outcome === 'offline' || outcome === 'signedOut') left = 'unanswered';
          else if (outcome === 'held') left ??= 'held';
          else if (outcome !== 'synced' && fixtureId !== undefined) onStuck(fixtureId);
        },
      );
      return left;
    },

    // Never longer than that, also when the phone's clock was set back.
    pause: () => Math.min(Math.max(busyUntil - Date.now(), 0), BUSY_MS + SPREAD_MS),

    onAnswer(listener) {
      answered.add(listener);
      return () => answered.delete(listener);
    },

    async savePack(orgId, fixtureId) {
      const user = userId();
      // First, so that the times are those of the request alone.
      await session.accessToken();
      const sentAt = Date.now();
      const pack = await session.api.scoring.pack(orgId, fixtureId);
      const receivedAt = Date.now();
      if (!pack?.state || !pack.fixture) throw noAnswer();
      if (user === null) return;
      await store.savePack(user, orgId, pack, { sentAt, receivedAt });
    },
  };
}
