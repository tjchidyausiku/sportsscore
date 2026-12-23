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
   * it. Rejects only when the phone's database fails.
   */
  sync(fixtureId: string, options?: { takeOver?: boolean }): Promise<SyncOutcome>;
  /** Sends every match. `left`: actions still unsent; `blocked`: what stood in the way first. */
  syncAll(): Promise<{ left: number; blocked: SyncOutcome | null }>;
  /** Fetches the match and keeps it for use without a connection. Rejects with an ApiError. */
  savePack(orgId: string, fixtureId: string): Promise<void>;
}

export function createScoringSync(deps: {
  session: Session;
  store: ScoringStore;
  baseUrl: string;
  deviceId: string;
}): ScoringSync {
  const { session, store, baseUrl, deviceId } = deps;
  const userId = () => session.state().user?.id ?? null;

  async function sync(
    fixtureId: string,
    { takeOver = false }: { takeOver?: boolean } = {},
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

    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<SyncOutcome>((resolve) => {
      timer = setTimeout(() => {
        limit.abort();
        resolve('offline');
      }, SYNC_MS);
    });
    try {
      return await Promise.race([run(), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    sync,

    async syncAll() {
      const user = userId();
      if (user === null) return { left: 0, blocked: 'signedOut' };
      let blocked: SyncOutcome | null = null;
      await eachLimited(await store.packs(user), 3, async ({ fixture }) => {
        const outcome = await sync(fixture.id);
        if (outcome !== 'synced') blocked ??= outcome;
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
      if (user === null || userId() !== user) return;
      await store.savePack(user, orgId, pack, { sentAt, receivedAt });
    },
  };
}
