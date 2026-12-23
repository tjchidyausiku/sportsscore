import 'server-only';
import { ApiError, createApiClient, type ApiClient } from '@ss/sdk';
import { cookies } from 'next/headers';
import { apiUrl } from './env';
import { refreshSession } from './refresh';
import { ACCESS_COOKIE, clearSession, REFRESH_COOKIE, writeSession } from './session';

/** Client for unauthenticated calls (login, register, logout). Server-only. */
export function publicApi(): ApiClient {
  return createApiClient({ baseUrl: apiUrl(), getAccessToken: () => null });
}

/**
 * Client that authenticates with the access token from the session cookie.
 * Server-only: Server Components, Server Actions and Route Handlers.
 *
 * `canSetCookies` must be true only where Next allows writing cookies (Server
 * Actions, Route Handlers). Server Components can't persist a rotated refresh
 * token, and refreshing without persisting it would make the next request
 * reuse the old token and revoke the whole family. There, a 401 simply
 * surfaces; middleware already refreshes expiring tokens before rendering.
 */
export async function serverApi({ canSetCookies = false } = {}): Promise<ApiClient> {
  const jar = await cookies();
  let access = jar.get(ACCESS_COOKIE)?.value ?? null;

  return createApiClient({
    baseUrl: apiUrl(),
    getAccessToken: () => access,
    onRefresh: async () => {
      if (!canSetCookies) return null;
      const refreshToken = jar.get(REFRESH_COOKIE)?.value;
      if (!refreshToken) return null;
      let pair;
      try {
        pair = await refreshSession(refreshToken);
      } catch {
        // API unreachable or 5xx: not a logout. Surface it instead of the 401.
        throw new ApiError(0, 'errors.network');
      }
      if (!pair) {
        clearSession(jar);
        return null;
      }
      writeSession(jar, pair);
      access = pair.accessToken;
      return access;
    },
  });
}
