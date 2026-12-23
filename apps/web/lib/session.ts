import 'server-only';
import type { TokenPair } from '@ss/sdk';
import { isLocalOrigin } from './env';

/**
 * Session tokens live only in httpOnly cookies. Nothing here is importable by
 * client components in a useful way: the browser never sees the token values.
 * Runtime-neutral (used by middleware, route handlers and server code).
 */
export const ACCESS_COOKIE = 'ss_at';
export const REFRESH_COOKIE = 'ss_rt';

/** Mirrors the API: access JWT 15 min, refresh token 30 days. */
const ACCESS_MAX_AGE_S = 15 * 60;
const REFRESH_MAX_AGE_S = 30 * 24 * 60 * 60;

/** Refresh proactively when the access token has less than this left. */
export const REFRESH_SKEW_S = 60;

export interface CookieOptions {
  httpOnly: boolean;
  sameSite: 'lax';
  secure: boolean;
  path: string;
  maxAge: number;
}

/** Anything with a Next-style `cookies.set(name, value, options)`. */
export interface CookieWriter {
  set(name: string, value: string, options: CookieOptions): unknown;
}

export function cookieOptions(maxAge: number): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: !isLocalOrigin(), path: '/', maxAge };
}

export function writeSession(jar: CookieWriter, pair: TokenPair): void {
  jar.set(ACCESS_COOKIE, pair.accessToken, cookieOptions(ACCESS_MAX_AGE_S));
  jar.set(REFRESH_COOKIE, pair.refreshToken, cookieOptions(REFRESH_MAX_AGE_S));
}

export function clearSession(jar: CookieWriter): void {
  jar.set(ACCESS_COOKIE, '', cookieOptions(0));
  jar.set(REFRESH_COOKIE, '', cookieOptions(0));
}

function decodeBase64Url(input: string): string {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  return atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

/**
 * Seconds until the access JWT expires, read WITHOUT verifying the signature.
 * Only used to decide when to refresh; the API still verifies every request.
 */
export function secondsUntilExpiry(token: string | undefined, nowMs = Date.now()): number {
  if (!token) return -1;
  const payload = token.split('.')[1];
  if (!payload) return -1;
  try {
    const exp = (JSON.parse(decodeBase64Url(payload)) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp - Math.floor(nowMs / 1000) : -1;
  } catch {
    return -1;
  }
}
