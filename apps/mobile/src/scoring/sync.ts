import { syncMatch, type ScoringStore, type SyncOutcome } from '@ss/scoring';
import { createApiClient } from '@ss/sdk';
import { limitedFetch, noAnswer } from '@/api/http';
import type { Session } from '@/session/session';
import { eachLimited } from './limited';

/** For one attempt to send a match, renewing the tokens included. */
export const SYNC_MS = 20_000;

export interface ScoringSync {
  /**
   * Sends what the signed-in user logged for the match. `takeOver` only when they asked for
   * it. Ends early, as `offline`, when `signal` does, and as `signedOut` when the user changes.
   * Rejects only when the phone's database fails.
   */
  sync(
    fixtureId: string,
    options?: { takeOver?: boolean; signal?: AbortSignal },
  ): Promise<SyncOutcome>;
  /**
   * Sends every match that has something to send, until one gets no answer: then the others
   * would not either. `left`: actions still unsent; `blocked`: what stood in the way first.
   */
  syncAll(signal?: AbortSignal): Promise<{ left: number; blocked: SyncOutcome | null }>;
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

  /**
   * Signing out deletes the squads. An answer that comes later must not bring them back, and
   * `syncMatch` saves one too.
   */
  const store: ScoringStore = {
    ...deps.store,
    savePack: async (user, ...rest) => {
      if (userId() === user) await deps.store.savePack(user, ...rest);
    },
  };

  /** Ends the attempts under way, each with what to call its end. */
  const attempts = new Set<(outcome: SyncOutcome) => void>();
  let user = userId();
  session.subscribe(() => {
    if (userId() === user) return;
    user = userId();
    for (const end of attempts) end('signedOut');
  });

  async function sync(
    fixtureId: string,
    { takeOver = false, signal }: { takeOver?: boolean; signal?: AbortSignal } = {},
  ): Promise<SyncOutcome> {
    const user = userId();
    if (user === null) return 'signedOut';
    const limit = new AbortController();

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
          fetch: limitedFetch(limit.signal),
        }),
        deviceId,
        fixtureId,
        userId: user,
        takeOver,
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
      return await Promise.race([ended, run()]);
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

  return {
    sync,

    async syncAll(signal) {
      const user = userId();
      if (user === null) return { left: 0, blocked: 'signedOut' };
      const matches = await waiting(user);
      let blocked: SyncOutcome | null = null;
      let going = matches.length > 0;
      const stop = (outcome: SyncOutcome): void => {
        blocked ??= outcome;
        going = false;
      };
      if (going) {
        // Once for all of them. Not waiting for it must not end it: its answer would be lost.
        const token = await Promise.race([
          session.accessToken().catch(() => 'offline' as const),
          aborted(signal),
        ]);
        if (token === 'offline') stop('offline');
        else if (token === null) stop('signedOut');
      }
      await eachLimited(matches, 3, async (fixtureId) => {
        if (!going) return;
        const outcome = await sync(fixtureId, { signal });
        if (outcome === 'offline' || outcome === 'signedOut') stop(outcome);
        else if (outcome !== 'synced') blocked ??= outcome;
      });
      return { left: await store.unsentCount(user), blocked };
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
