import 'server-only';
import { createTranslator, DEFAULT_LOCALE } from '@ss/i18n';
import { NextResponse, type NextRequest } from 'next/server';
import { loadWidget } from './embed-data';
import { findItem, findSite, siteApi } from './public-api';

/** How middleware answers requests for public websites, on {slug}.<site domain>. */

/** The addresses of one segment that app/site/[slug] answers; '' is the home page. */
const SITE_PAGES = new Set([
  '',
  'fixtures',
  'results',
  'tables',
  'teams',
  'news',
  'calendar.ics',
  'sitemap.xml',
  'robots.txt',
]);

/** Those of two segments, by the first: a page about one item, and how to find the item. */
const SITE_ITEMS = new Map<
  string,
  (site: ReturnType<typeof siteApi>, id: string) => Promise<unknown>
>([
  ['teams', (site, id) => site.team(id)],
  ['matches', (site, id) => site.fixture(id)],
  ['news', (site, id) => site.newsPost(id)],
]);

/** What ids and news slugs look like. Anything else names nothing, so the API is not asked. */
const ITEM_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** Request header that tells the layout the visitor's path; empty for a missing page. */
export const SITE_PATH_HEADER = 'x-site-path';

/**
 * Paths passed on as they are. In production only what a page needs of Next's own:
 * any other, such as /_next/login, may render a page of the workspace. The
 * development server has more of them.
 */
const PASSED_ON =
  process.env.NODE_ENV === 'production'
    ? /^\/(?:media\/[^/]+|embed\.js|_next\/image|_next\/static\/.*)$/
    : /^\/(?:media\/[^/]+|embed\.js|_next\/.*)$/;

const NO_FRAMES = "frame-ancestors 'none'";

/** Widgets are the only pages that other websites may frame. On every answer below /embed/. */
const EMBED_HEADERS = {
  'content-security-policy': 'frame-ancestors *',
  'x-robots-tag': 'noindex',
};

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
function plainPage(
  status: number,
  title: string,
  body: string,
  extraHeaders: Record<string, string> = {},
): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="${DEFAULT_LOCALE}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:1rem/1.5 system-ui,sans-serif;color:#0f172a;background:#f8fafc}main{padding:1.5rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .5rem}p{margin:0;color:#475569}</style>
</head>
<body><main><h1>${title}</h1>${body && `<p>${body}</p>`}</main></body>
</html>
`;
  return new NextResponse(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': NO_FRAMES,
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

const t = createTranslator(DEFAULT_LOCALE);

/** The one answer for every address without a public page of its own. */
export function missingPage(): NextResponse {
  return plainPage(404, t('public.notFound'), t('public.notFoundBody'));
}

/** Whether a site has a page at `pathname`. Throws when the API does not answer. */
async function hasPage(slug: string, pathname: string): Promise<boolean> {
  const [first = '', id, ...rest] = pathname.slice(1).split('/');
  if (id === undefined) return SITE_PAGES.has(first);
  const find = SITE_ITEMS.get(first);
  if (!find || rest.length > 0 || !ITEM_ID.test(id)) return false;
  return (await findItem(find(siteApi(slug), id))) !== null;
}

/**
 * A widget, at /embed/<widget>. Whatever is wrong with the address, the answer is
 * the same, and says nothing about the site.
 */
async function serveEmbed(req: NextRequest, slug: string, headers: Headers): Promise<NextResponse> {
  const { pathname, searchParams } = req.nextUrl;
  const [widget = '', ...rest] = pathname.slice('/embed/'.length).split('/');
  const given = (name: string) => {
    const values = searchParams.getAll(name);
    return values.length > 1 ? values : values[0];
  };
  const query = { division: given('division'), team: given('team') };
  try {
    if (rest.length > 0 || !(await loadWidget(slug, widget, query))) {
      return plainPage(404, t('embed.unavailable'), '', EMBED_HEADERS);
    }
  } catch (err) {
    console.error(`[embed] ${slug}: the API did not answer`, err);
    return plainPage(503, t('embed.unavailableNow'), t('public.unavailableBody'), EMBED_HEADERS);
  }
  const url = req.nextUrl.clone();
  url.pathname = `/embed/${slug}/${widget}`;
  const res = NextResponse.rewrite(url, { request: { headers } });
  for (const [name, value] of Object.entries(EMBED_HEADERS)) res.headers.set(name, value);
  return res;
}

/**
 * A request on a site's own address. It never touches the session: a page there
 * must not see a cookie, and no server action may run (Next accepts them on any
 * page address), so everything but reading is refused.
 *
 * Whether the site, and the team, match or post, exists is asked here and not only
 * by the page: a page that throws or calls `notFound()` sends an empty body, filled
 * in by JavaScript. The page then gets the same remembered answers.
 */
export async function serveSite(req: NextRequest, slug: string): Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  const embed = pathname.startsWith('/embed/');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new NextResponse(null, {
      status: 405,
      headers: { allow: 'GET, HEAD', ...(embed && EMBED_HEADERS) },
    });
  }
  const headers = new Headers(req.headers);
  headers.delete('cookie');
  headers.delete('x-forwarded-host');
  headers.set(SITE_PATH_HEADER, '');
  const request = { headers };

  if (PASSED_ON.test(pathname)) return NextResponse.next({ request });
  if (embed) return serveEmbed(req, slug, headers);

  let known: boolean;
  try {
    if (!(await findSite(slug))) return missingPage();
    known = await hasPage(slug, pathname);
  } catch (err) {
    console.error(`[site] ${slug}: the API did not answer`, err);
    return plainPage(503, t('public.unavailable'), t('public.unavailableBody'));
  }
  if (known) headers.set(SITE_PATH_HEADER, pathname);
  const url = req.nextUrl.clone();
  url.pathname = `/site/${slug}${known ? pathname : '/not-found'}`;
  const res = NextResponse.rewrite(url, { request, status: known ? 200 : 404 });
  // next.config.ts goes by the visitor's path, and leaves out /embed and /EMBED/x.
  res.headers.set('content-security-policy', NO_FRAMES);
  return res;
}
