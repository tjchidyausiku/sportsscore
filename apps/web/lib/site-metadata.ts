import type { PublicSite } from '@ss/sdk';
import type { Metadata } from 'next';
import { siteUrl } from './env';

const MAX_DESCRIPTION = 160;

/** The start of a text on one line, for a description. */
export function summary(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  if (chars.length <= MAX_DESCRIPTION) return chars.join('');
  return `${chars
    .slice(0, MAX_DESCRIPTION - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * What search engines and shared links show of a page. `path` is the page's
 * canonical address: without filters or a cursor. The home page has no `title`.
 */
export function pageMetadata(
  site: PublicSite,
  page: { title?: string; description: string; path: string },
): Metadata {
  const { path } = page;
  const title = page.title === undefined ? site.name : `${page.title} | ${site.name}`;
  const description = summary(page.description);
  const url = siteUrl(site.slug, path);
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      title,
      description,
      url,
      siteName: site.name,
      images: site.logoUrl ? [siteUrl(site.slug, site.logoUrl)] : undefined,
    },
    twitter: { card: 'summary' },
  };
}
