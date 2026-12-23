import { describe, expect, it } from 'vitest';
import { RESERVED_SLUGS, normaliseSlug, validateSlug } from '../src/index';

const RESERVED = [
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

describe('validateSlug', () => {
  it.each(['abc', 'harare-city-fc', 'harare-league', 'a1b', 'club-2026', 'a'.repeat(40), '123'])(
    'accepts %s',
    (slug) => {
      expect(validateSlug(slug)).toBe('ok');
    },
  );

  it.each([
    ['too short', 'ab'],
    ['too long', 'a'.repeat(41)],
    ['empty', ''],
    ['uppercase', 'Harare'],
    ['leading hyphen', '-abc'],
    ['trailing hyphen', 'abc-'],
    ['underscore', 'ab_c'],
    ['space', 'ab c'],
    ['dot', 'ab.c'],
    ['unicode', 'abç'],
    ['padded', ' abc '],
    ['punycode label', 'xn--abc'],
    ['hyphens in positions 3 and 4', 'ab--cd'],
  ])('rejects %s as invalid', (_label, slug) => {
    expect(validateSlug(slug)).toBe('invalid');
  });

  it('allows a double hyphen elsewhere', () => {
    expect(validateSlug('abc--def')).toBe('ok');
  });

  it.each(RESERVED)('rejects %s as reserved', (slug) => {
    expect(validateSlug(slug)).toBe('reserved');
  });

  it('exposes exactly the reserved list', () => {
    expect([...RESERVED_SLUGS].sort()).toEqual([...RESERVED].sort());
  });
});

describe('normaliseSlug', () => {
  it('trims and lower-cases', () => {
    expect(normaliseSlug('  Harare-League ')).toBe('harare-league');
  });
});
