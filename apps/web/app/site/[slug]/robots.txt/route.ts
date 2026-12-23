import { publicCacheSeconds, siteUrl } from '@/lib/env';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${siteUrl(slug, '/sitemap.xml')}\n`, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': `public, max-age=${publicCacheSeconds()}`,
    },
  });
}
