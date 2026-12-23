/** Longest slug of a news post, with any suffix. */
export const MAX_NEWS_SLUG = 80;

/** Cut to `length`, never ending in a hyphen. */
const cut = (slug: string, length: number): string => slug.slice(0, length).replace(/-$/, '');

/**
 * A title as a URL segment: a-z, 0-9 and single hyphens, accents removed. A title
 * with none of those (only emoji, another script) becomes `post`.
 */
export function newsSlugBase(title: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return cut(words, MAX_NEWS_SLUG) || 'post';
}

/** `base-suffix`, shortening the base so that the whole still fits. */
export function withSuffix(base: string, suffix: string): string {
  return `${cut(base, MAX_NEWS_SLUG - suffix.length - 1)}-${suffix}`;
}

/** `base`, else the first of `base-2`, `base-3`, ... that is not taken. */
export function nextFreeSlug(base: string, taken: ReadonlySet<string>): string {
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = withSuffix(base, String(n));
  return slug;
}
