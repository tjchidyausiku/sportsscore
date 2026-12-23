import { RESERVED_SLUGS, validateSlug } from './slug';

describe('validateSlug', () => {
  it.each(['abc', 'harare-city-fc', 'a1b', 'club-2026', 'a'.repeat(40), '123'])(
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
  ])('rejects %s as invalid', (_label, slug) => {
    expect(validateSlug(slug)).toBe('invalid');
  });

  it.each(['www', 'api', 'admin', 'app', 'static'])('rejects %s as reserved', (slug) => {
    expect(validateSlug(slug)).toBe('reserved');
  });

  it('exposes exactly the reserved list', () => {
    expect([...RESERVED_SLUGS].sort()).toEqual(['admin', 'api', 'app', 'static', 'www']);
  });
});
