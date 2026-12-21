import { ApiError, createApiClient, type TokenPair } from '@ss/sdk';
import { apiUrl } from './env';

/**
 * Single-flight refresh across concurrent requests in this server process.
 *
 * The API rotates refresh tokens and revokes the whole family when an old one
 * is reused, so two requests carrying the same cookie must not both refresh.
 * Results are remembered briefly, so a request that arrives just after the
 * rotation (still carrying the old cookie) gets the same new pair.
 *
 * Scope: per process (and per Next runtime: edge middleware and node route
 * handlers each have their own map). Multi-instance deployments need a shared
 * store (e.g. Redis) or sticky sessions; see the task report.
 */
const REMEMBER_MS = 30_000;
const entries = new Map<string, { result: Promise<TokenPair | null>; at: number }>();

function prune(now: number): void {
  for (const [key, entry] of entries) {
    if (now - entry.at > REMEMBER_MS) entries.delete(key);
  }
}

/**
 * Resolves the new pair, or null when the API rejected the refresh token
 * (session is over). Network/5xx failures reject and are not remembered.
 */
export function refreshSession(refreshToken: string): Promise<TokenPair | null> {
  const now = Date.now();
  prune(now);
  const hit = entries.get(refreshToken);
  if (hit) return hit.result;

  const api = createApiClient({ baseUrl: apiUrl(), getAccessToken: () => null });
  const result = api.auth.refresh(refreshToken).then(
    (pair): TokenPair => ({ accessToken: pair.accessToken, refreshToken: pair.refreshToken }),
    (err: unknown) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 400)) return null;
      entries.delete(refreshToken);
      throw err;
    },
  );
  entries.set(refreshToken, { result, at: now });
  return result;
}
