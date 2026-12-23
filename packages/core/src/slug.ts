/** Words an org may never claim: each is, or could become, a subdomain of our own. */
export const RESERVED_SLUGS: readonly string[] = [
  'www',
  'api',
  'admin',
  'app',
  'static',
  'mail',
  'smtp',
  'ftp',
  'cdn',
  'media',
  'assets',
  'embed',
  'docs',
  'help',
  'support',
  'status',
  'blog',
  'dev',
  'staging',
  'test',
  'demo',
  'login',
  'auth',
  'account',
  'billing',
  'pay',
  'mobile',
  'sportsscore',
];

/** 3-40 chars of [a-z0-9-], no leading/trailing hyphen. Input must already be lowercased. */
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;

export type SlugCheck = 'ok' | 'invalid' | 'reserved';

/** Callers normalise first (trim + lowercase); anything else is 'invalid'. */
export function validateSlug(slug: string): SlugCheck {
  // `--` in positions 3 and 4 marks an encoded domain label (`xn--`).
  if (!SLUG_PATTERN.test(slug) || slug.slice(2, 4) === '--') return 'invalid';
  if (RESERVED_SLUGS.includes(slug)) return 'reserved';
  return 'ok';
}

export function normaliseSlug(slug: string): string {
  return slug.trim().toLowerCase();
}
