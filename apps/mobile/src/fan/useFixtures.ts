import type { PublicFixture } from '@ss/sdk';
import { useFan } from '@/AppProvider';
import { keys, type Filter, type ListView } from './keys';
import { usePages, type Pages } from './usePages';

const idOf = ({ id }: PublicFixture): string => id;

/** The matches of a site, a team or a division. A null slug asks for nothing. */
export function useFixtures(
  slug: string | null,
  filter: Filter,
  view: ListView,
): Pages<PublicFixture> {
  const { data, site } = useFan();
  const key = slug === null ? null : keys.fixtures(slug, filter, view);
  return usePages(
    key,
    async (cursor) => {
      const order = data.begin();
      const page = await site(slug ?? '').fixtures({ ...filter, view, cursor });
      if (cursor !== undefined && Array.isArray(page?.items)) {
        data.learn(slug ?? '', page.items, order);
      }
      return page;
    },
    idOf,
  );
}
