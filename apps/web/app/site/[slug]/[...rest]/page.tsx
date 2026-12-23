import { notFound } from 'next/navigation';
import { SiteNotFound } from '@/components/site/SiteNotFound';
import { siteText } from '@/lib/i18n';
import { loadSite } from '@/lib/public-api';

type Params = Promise<{ slug: string; rest: string[] }>;

/**
 * Every address of a site without a page. Middleware sends most of them here as
 * `/not-found` with status 404 already set, so the page can be rendered whole:
 * `notFound()` sends an empty body that needs JavaScript. It is left for what
 * middleware does not see, a deeper path below an existing page. The title comes
 * from not-found.tsx: Next looks there when the status is 404.
 */
export default async function MissingPage({ params }: { params: Params }) {
  const { slug, rest } = await params;
  const { t } = siteText(await loadSite(slug));
  if (rest.join('/') !== 'not-found') notFound();
  return <SiteNotFound t={t} />;
}
