import type { NotificationBehavior } from 'expo-notifications';
import { isId, isSlug } from '@/fan/ids';

/**
 * The page of the match that a message is about, or null when it does not name one properly:
 * anybody who has the phone's token can send it any data.
 */
export function linkFor(data: unknown): string | null {
  const { slug, fixtureId } = (data ?? {}) as { slug?: unknown; fixtureId?: unknown };
  return isSlug(slug) && isId(fixtureId) ? `/match/${slug}/${fixtureId}` : null;
}

export const NOT_SHOWN: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

/** How a message that arrives while the app is in front is shown, on the page at `path`. */
export function presentation(data: unknown, path: string, wanted: boolean): NotificationBehavior {
  // A scorer must not be disturbed, nor a banner cover a button at the wrong moment.
  const scoring = path.startsWith('/scoring/');
  if (!wanted || scoring || linkFor(data) === path) return NOT_SHOWN;
  return { ...NOT_SHOWN, shouldShowBanner: true, shouldShowList: true };
}
