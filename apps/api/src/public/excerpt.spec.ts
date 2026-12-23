import { excerpt } from './excerpt';

const length = (s: string) => [...s].length;

describe('excerpt', () => {
  it('collapses whitespace and leaves a short text whole', () => {
    expect(excerpt('  One\n\n two\tthree  ')).toBe('One two three');
    expect(excerpt('a'.repeat(200))).toBe('a'.repeat(200));
    expect(excerpt('🏆'.repeat(200))).toBe('🏆'.repeat(200));
  });

  it('cuts at a word, within 200 characters, with an ellipsis', () => {
    const result = excerpt('word '.repeat(60));
    expect(result).toBe(`${'word '.repeat(40).trimEnd()}…`);
    expect(length(result)).toBeLessThanOrEqual(200);
  });

  it('keeps a word that ends exactly at the limit', () => {
    const head = `${'a'.repeat(100)} ${'b'.repeat(98)}`;
    expect(excerpt(`${head} and more`)).toBe(`${head}…`);
  });

  it('cuts a single long word hard', () => {
    expect(excerpt('x'.repeat(300))).toBe(`${'x'.repeat(199)}…`);
  });

  it.each(['🏆', '👨‍👩‍👧‍👦', '🇿🇼', 'é'])('never splits %s', (emoji) => {
    const result = excerpt(emoji.repeat(300));
    expect(result.endsWith('…')).toBe(true);
    expect(length(result)).toBeLessThanOrEqual(200);
    const kept = result.slice(0, -1);
    expect(kept).toBe(emoji.repeat(kept.length / emoji.length));
    expect(kept.length).toBeGreaterThan(0);
  });
});
