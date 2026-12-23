import { formatInZone } from '@ss/core';
import type { Locale, Translator } from '@ss/i18n';
import type { NewsPostView } from '@ss/sdk';

/** "Draft", or "Published" with the date and time in the organisation's time zone. */
export function postState(
  post: Pick<NewsPostView, 'publishedAt'>,
  timeZone: string,
  locale: Locale,
  t: Translator,
): string {
  if (!post.publishedAt) return t('news.draft');
  return t('news.publishedOn', {
    date: formatInZone(new Date(post.publishedAt), timeZone, locale),
  });
}
