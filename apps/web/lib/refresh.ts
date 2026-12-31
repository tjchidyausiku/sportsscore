import 'server-only';
import { ApiError, createApiClient, type TokenPair } from '@ss/sdk';
import { apiUrl } from './env';

/**
 * Single-flight refresh across concurrent requests in this server process.
 *
 * The API rotates refresh tokens. An old one can be repeated for four hours, but
 * that kills the pair it gave before, and presenting a dead one revokes the
 * whole family, so two requests carrying the same cookie must not both refresh.
 * A result is remembered for a short window, so a request that arrives just
 * after the rotation (still carrying the old cookie) gets the same new pair.
 *
 * Trade-off: during that window the OLD refresh token can obtain the new pair
 * without the API seeing reuse. A stolen token could do the same, so the window
 * is kept just long enough for concurrent navigations/prefetches (5s), and
 * logout marks entries revoked (see `revokeRefreshToken`).
 *
 * Scope: one process. The map lives on `globalThis` so middleware (node
 * runtime) and route handlers share it even if bundled separately.
 * Multi-instance deployments need a shared store (e.g. Redis) or sticky
 * sessions.
 */
export const REMEMBER_MS = 5_000;

interface Entry {
  result: Promise<TokenPair | null>;
  at: number;
  /** Set once the refresh resolves, so logout can find the entry by its new token. */
  pair?: TokenPair | null;
  revoked?: boolean;
}

const STORE = Symbol.for('ss.web.refreshMemo');
const holder = globalThis as unknown as Record<typeof STORE, Map<string, Entry> | undefined>;
const entries: Map<string, Entry> = (holder[STORE] ??= new Map());

function prune(now: number): void {
  for (const [key, entry] of entries) {
    if (now - entry.at >= REMEMBER_MS) entries.delete(key);
  }
}

/**
 * Resolves the new pair, or null when the session is over (the API rejected
 * the refresh token, or it was revoked by logout). Network/5xx failures reject
 * and are not remembered.
 */
export function refreshSession(refreshToken: string): Promise<TokenPair | null> {
  const now = Date.now();
  prune(now);
  const hit = entries.get(refreshToken);
  if (hit) return hit.revoked ? Promise.resolve(null) : hit.result;

  const api = createApiClient({ baseUrl: apiUrl(), getAccessToken: () => null });
  const entry: Entry = { at: now, result: Promise.resolve(null) };
  entry.result = api.auth.refresh(refreshToken).then(
    (pair): TokenPair | null => {
      entry.pair = { accessToken: pair.accessToken, refreshToken: pair.refreshToken };
      return entry.revoked ? null : entry.pair;
    },
    (err: unknown) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 400)) {
        entry.pair = null;
        return null;
      }
      if (entries.get(refreshToken) === entry) entries.delete(refreshToken);
      throw err;
    },
  );
  entries.set(refreshToken, entry);
  return entry.result;
}

/**
 * Called on logout with the session's current refresh token: any remembered
 * rotation that used it, or produced it, stops being served.
 */
export function revokeRefreshToken(refreshToken: string): void {
  for (const [key, entry] of entries) {
    if (key === refreshToken || entry.pair?.refreshToken === refreshToken) entry.revoked = true;
  }
}

/** Test-only. */
export function resetRefreshMemo(): void {
  entries.clear();
}
