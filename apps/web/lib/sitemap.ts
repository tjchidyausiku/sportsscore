import 'server-only';
import type { Page } from '@ss/sdk';
import { uncachedSiteApi } from './public-api';
import { sharedCache, type Kept } from './shared-cache';
import { currentDivisions } from './site-divisions';

const PAGES = ['/', '/fixtures', '/results', '/tables', '/teams', '/news'];

/** The largest page the API gives. */
const LIMIT = 100;
/**
 * The most requests for matches and for news: one sitemap lists up to 6,000
 * matches (fewer when there are many divisions, each of which takes a request at
 * least) and the 1,000 newest posts. The rest can still be found by links.
 */
const MATCH_REQUESTS = 60;
const NEWS_REQUESTS = 10;

/** Items of a paged list, for as long as `budget` has requests left. */
async function collect<T>(
  budget: { left: number },
  load: (cursor?: string) => Promise<Page<T>>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  while (budget.left > 0) {
    budget.left--;
    const page = await load(cursor);
    items.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return items;
}

/** Finished lists by slug. Their many parts would push everything else out of the shared cache. */
const lists = sharedCache<string[]>('sitemaps', 50, () => true);

/** The pages of a site: lists, teams, matches of the current seasons, and news. */
export const sitemapPaths = (slug: string): Promise<Kept<string[]>> =>
  lists(slug, () => findPaths(slug));

async function findPaths(slug: string): Promise<string[]> {
  const api = uncachedSiteApi(slug);
  const [competitions, teams, news] = await Promise.all([
    api.competitions(),
    api.teams(),
    collect({ left: NEWS_REQUESTS }, (cursor) => api.news({ cursor, limit: LIMIT })),
  ]);
  const matches: string[] = [];
  const budget = { left: MATCH_REQUESTS };
  // One at a time, so that a crawler does not cost the API a burst.
  for (const { division } of currentDivisions(competitions)) {
    const fixtures = await collect(budget, (cursor) =>
      api.fixtures({ divisionId: division.id, cursor, limit: LIMIT }),
    );
    matches.push(...fixtures.map((f) => `/matches/${f.id}`));
  }
  return [
    ...PAGES,
    ...teams.map((team) => `/teams/${team.id}`),
    ...matches,
    ...news.map((post) => `/news/${post.slug}`),
  ];
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

export function sitemapXml(urls: readonly string[]): string {
  const escaped = urls.map((url) => url.replace(/[&<>"']/g, (char) => ENTITIES[char] as string));
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${escaped.map((url) => `<url><loc>${url}</loc></url>`).join('\n')}
</urlset>
`;
}
