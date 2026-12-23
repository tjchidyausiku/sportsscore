import 'server-only';
import { createTranslator, DEFAULT_LOCALE } from '@ss/i18n';
import { NextResponse, type NextRequest } from 'next/server';
import { findSite } from './public-api';

/** How middleware answers requests for public websites, on {slug}.<site domain>. */

/** First path segments that have a page in app/site/[slug]; '' is the home page. */
const SITE_PAGES = new Set(['']);

const NO_FRAMES = "frame-ancestors 'none'";

/**
 * True for the folders that hold the public pages. Their paths are only for
 * rewrites, so nobody may ask for them, however the path is spelled.
 */
export function isInternalPath(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Not decodable: compared as it is.
  }
  const first = path
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(Boolean)[0];
  return first === 'site' || first === 'embed';
}

/** A small page made here, for when there is no site to render one with. */
function plainPage(status: number, title: string, body: string): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="${DEFAULT_LOCALE}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:1rem/1.5 system-ui,sans-serif;color:#0f172a;background:#f8fafc}main{padding:1.5rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0;color:#475569}</style>
</head>
<body><main><h1>${title}</h1><p>${body}</p></main></body>
</html>
`;
  return new NextResponse(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': NO_FRAMES,
      'x-content-type-options': 'nosniff',
    },
  });
}

const t = createTranslator(DEFAULT_LOCALE);

/** The one answer for every address without a public page of its own. */
export function missingPage(): NextResponse {
  return plainPage(404, t('public.notFound'), t('public.notFoundBody'));
}

/**
 * A request on a site's own address. It never touches the session: a page there
 * must not see a cookie, and no server action may run (Next accepts them on any
 * page address), so everything but reading is refused.
 *
 * Whether the site exists is asked here and not only by the page: a page that
 * throws or calls `notFound()` sends an empty body, filled in by JavaScript.
 */
export async function serveSite(req: NextRequest, slug: string): Promise<NextResponse> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new NextResponse(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const headers = new Headers(req.headers);
  headers.delete('cookie');
  headers.delete('x-forwarded-host');
  const request = { headers };

  const { pathname } = req.nextUrl;
  if (/^\/(?:media\/[^/]+|embed\.js|_next\/.*)$/.test(pathname))
    return NextResponse.next({ request });

  const url = req.nextUrl.clone();
  if (pathname.startsWith('/embed/')) {
    url.pathname = `/embed/${slug}${pathname.slice('/embed'.length)}`;
    return NextResponse.rewrite(url, { request });
  }

  try {
    if (!(await findSite(slug))) return missingPage();
  } catch (err) {
    console.error(`[site] ${slug}: the API did not answer`, err);
    return plainPage(503, t('public.unavailable'), t('public.unavailableBody'));
  }
  const known = SITE_PAGES.has(pathname.split('/')[1] ?? '');
  url.pathname = `/site/${slug}${known ? pathname : '/not-found'}`;
  const res = NextResponse.rewrite(url, { request, status: known ? 200 : 404 });
  // next.config.ts goes by the visitor's path, and leaves out /embed and /EMBED/x.
  res.headers.set('content-security-policy', NO_FRAMES);
  return res;
}
