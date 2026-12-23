import { DEFAULT_LOCALE, isLocale } from '@ss/i18n';
import type { TokenPair } from '@ss/sdk';
import { NextResponse, type NextRequest } from 'next/server';
import { siteDomain, webOrigin } from './lib/env';
import { parseHost } from './lib/hosts';
import { refreshSession } from './lib/refresh';
import {
  ACCESS_COOKIE,
  clearSession,
  REFRESH_COOKIE,
  REFRESH_SKEW_S,
  secondsUntilExpiry,
  writeSession,
} from './lib/session';
import { isInternalPath, missingPage, serveSite } from './lib/site-routing';

/** Sections that need a session: /[locale]/dashboard, /[locale]/orgs/... */
const PROTECTED = new Set(['dashboard', 'orgs']);
/** A first segment that looks like a locale code we don't support (e.g. `fr`, `pt-br`). */
const LOCALE_LIKE = /^[a-z]{2}(-[a-z]{2})?$/i;

function redirectTo(req: NextRequest, pathname: string): NextResponse {
  const url = req.nextUrl.clone();
  url.pathname = pathname;
  return NextResponse.redirect(url);
}

/** Data for Next's older router, which nothing here uses; it would render pages at other addresses. */
const DATA_PATH = /^\/_next\/data(?:\/|$)/;

/** Paths of the workspace that need neither a locale nor a session: files, route handlers, Next's own. */
const PLAIN_PATH = /^\/(?:api\/|_next\/|.*\.)/;

/**
 * Decides by host first. Only the `Host` header counts: `X-Forwarded-Host` is
 * whatever the client likes to say.
 */
export async function middleware(req: NextRequest): Promise<NextResponse> {
  const target = parseHost(req.headers.get('host'), {
    webHost: new URL(webOrigin()).host,
    siteDomain: siteDomain(),
  });
  if (target.kind === 'none' || DATA_PATH.test(req.nextUrl.pathname)) return missingPage();
  if (target.kind === 'site') return serveSite(req, target.slug);

  const { pathname } = req.nextUrl;
  if (isInternalPath(pathname)) return missingPage();
  if (PLAIN_PATH.test(pathname)) return NextResponse.next();
  return serveWorkspace(req);
}

async function serveWorkspace(req: NextRequest): Promise<NextResponse> {
  const segments = req.nextUrl.pathname.split('/').filter(Boolean);
  const first = segments[0] ?? '';

  // 1. Locale prefix: `/` -> `/en`; unknown prefixes -> `/en/...`.
  if (!isLocale(first)) {
    const rest = LOCALE_LIKE.test(first) ? segments.slice(1) : segments;
    return redirectTo(req, '/' + [DEFAULT_LOCALE, ...rest].join('/'));
  }
  const locale = first;
  const section = segments[1];

  // 2. Session: refresh an expired/expiring access token before rendering, so
  //    Server Components (which can't write cookies) always see a fresh one.
  let access = req.cookies.get(ACCESS_COOKIE)?.value;
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  let rotated: TokenPair | null = null;
  let ended = false;

  if (refreshToken && secondsUntilExpiry(access) < REFRESH_SKEW_S) {
    try {
      rotated = await refreshSession(refreshToken);
      if (rotated) {
        access = rotated.accessToken;
        req.cookies.set(ACCESS_COOKIE, rotated.accessToken);
        req.cookies.set(REFRESH_COOKIE, rotated.refreshToken);
      } else {
        ended = true;
        access = undefined;
        req.cookies.delete(ACCESS_COOKIE);
        req.cookies.delete(REFRESH_COOKIE);
      }
    } catch {
      // API unreachable: leave cookies alone; the page will surface the error.
    }
  }
  const signedIn = secondsUntilExpiry(access) > 0;

  // 3. Routing.
  let res: NextResponse;
  if (!section) {
    res = redirectTo(req, `/${locale}/${signedIn ? 'dashboard' : 'login'}`);
  } else if (PROTECTED.has(section) && !signedIn) {
    res = redirectTo(req, `/${locale}/login`);
  } else {
    // Forward the (possibly rotated) cookies to the page being rendered.
    res = NextResponse.next({ request: { headers: req.headers } });
  }

  if (rotated) writeSession(res.cookies, rotated);
  if (ended) clearSession(res.cookies);
  return res;
}

export const config = {
  // Node runtime: shares the in-process refresh memo (lib/refresh.ts) with
  // route handlers, so logout can revoke a remembered rotation.
  runtime: 'nodejs',
  // Everything but Next's static files. Not all of `/_next/`: Next runs a server
  // action posted to any page address, even an unknown one such as `/_next/x`,
  // and a site host must refuse it.
  matcher: ['/((?!_next/static/).*)'],
};
