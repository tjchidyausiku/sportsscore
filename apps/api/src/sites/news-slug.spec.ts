import { newsSlugBase, nextFreeSlug, withSuffix } from './news-slug';

describe('newsSlugBase', () => {
  it.each([
    ['Harare Derby: Dynamos win 2-1!', 'harare-derby-dynamos-win-2-1'],
    ['Équipe São Tomé', 'equipe-sao-tome'],
    ['  --Spaced--  out--  ', 'spaced-out'],
    ['🎉🏆', 'post'],
    ['Новости', 'post'],
    ['---', 'post'],
  ])('%j -> %s', (title, slug) => expect(newsSlugBase(title)).toBe(slug));

  it('is at most 80 characters and never ends in a hyphen', () => {
    expect(newsSlugBase('a'.repeat(160))).toBe('a'.repeat(80));
    expect(newsSlugBase(`${'a'.repeat(79)} b`)).toBe('a'.repeat(79));
  });
});

describe('withSuffix', () => {
  it('keeps the whole slug within 80 characters', () => {
    expect(withSuffix('derby', '2')).toBe('derby-2');
    expect(withSuffix('a'.repeat(80), '12')).toBe(`${'a'.repeat(77)}-12`);
    expect(withSuffix(`${'a'.repeat(77)}-bb`, '2')).toBe(`${'a'.repeat(77)}-2`);
  });
});

describe('nextFreeSlug', () => {
  it('takes the base, then -2, -3 and so on', () => {
    expect(nextFreeSlug('derby', new Set())).toBe('derby');
    expect(nextFreeSlug('derby', new Set(['derby']))).toBe('derby-2');
    expect(nextFreeSlug('derby', new Set(['derby', 'derby-2', 'derby-4']))).toBe('derby-3');
  });
});
