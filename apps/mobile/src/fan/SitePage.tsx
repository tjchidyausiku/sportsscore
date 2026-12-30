import type { PublicSite } from '@ss/sdk';
import type { ReactElement } from 'react';
import { useFan } from '@/AppProvider';
import { Screen } from '@/ui';
import { Unloaded, Waiting } from './Freshness';
import { keys } from './keys';
import { Missing, type MissingWhat } from './Missing';
import { useCached, type Cached } from './useCached';

export function useSite(slug: string | null): Cached<PublicSite> {
  const { site } = useFan();
  return useCached(slug === null ? null : keys.site(slug), () => site(slug ?? '').get());
}

/**
 * What stands in place of a page that lacks some of its `parts`; null when all are there.
 * `what` is the thing that the page is about.
 */
export function standIn(
  parts: readonly Pick<Cached<unknown>, 'data' | 'failure' | 'refresh'>[],
  what: MissingWhat,
): ReactElement | null {
  const failed = (failure: string) => parts.some((part) => part.failure === failure);
  if (failed('unpublished')) return page(<Missing what="org" />);
  if (failed('missing')) return page(<Missing what={what} />);
  const lacking = parts.filter(({ data }) => data === null);
  if (lacking.length === 0) return null;
  if (!lacking.some(({ failure }) => failure !== null)) return page(<Waiting />);
  return page(<Unloaded onRetry={() => lacking.forEach(({ refresh }) => refresh())} />);
}

const page = (content: ReactElement): ReactElement => <Screen>{content}</Screen>;

/** The oldest of what could not be updated. */
export function staleSince(parts: readonly Pick<Cached<unknown>, 'staleSince'>[]): Date | null {
  const times = parts.flatMap((part) => part.staleSince?.getTime() ?? []);
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}
