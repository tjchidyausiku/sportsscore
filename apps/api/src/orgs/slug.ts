/** Subdomain-like words an org may never claim. */
export const RESERVED_SLUGS: readonly string[] = ['www', 'api', 'admin', 'app', 'static'];

/** 3-40 chars of [a-z0-9-], no leading/trailing hyphen. Input must already be lowercased. */
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

export type SlugCheck = 'ok' | 'invalid' | 'reserved';

/** Callers normalise first (trim + lowercase); anything else is 'invalid'. */
export function validateSlug(slug: string): SlugCheck {
  if (!SLUG_PATTERN.test(slug)) return 'invalid';
  if (RESERVED_SLUGS.includes(slug)) return 'reserved';
  return 'ok';
}

export function normaliseSlug(slug: string): string {
  return slug.trim().toLowerCase();
}
