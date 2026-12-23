import { publicCacheSeconds, siteUrl } from '@/lib/env';
import { fail } from '@/lib/relay';
import { sitemapPaths, sitemapXml } from '@/lib/sitemap';

/** A part that fails fails it all: a crawler asks again, but would believe a short list. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  let paths: string[];
  try {
    paths = await sitemapPaths(slug);
  } catch (err) {
    console.error(`[site] ${slug}: no sitemap`, err);
    return fail(503);
  }
  return new Response(sitemapXml(paths.map((path) => siteUrl(slug, path))), {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': `public, max-age=${publicCacheSeconds()}`,
    },
  });
}
