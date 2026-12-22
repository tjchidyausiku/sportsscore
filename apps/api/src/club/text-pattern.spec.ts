import { NO_CONTROL_CHARS } from './common';

describe('NO_CONTROL_CHARS', () => {
  it.each([
    ['plain', 'Harare Sports Club', true],
    ['accents and astral characters', 'Caf\u00e9 \u{1F600} \u0644', true],
    ['NUL', 'a\u0000b', false],
    ['newline', 'a\nb', false],
    ['C1 control', 'a\u0085b', false],
    ['lone high surrogate', 'a\ud800b', false],
    ['lone low surrogate', 'a\udc00b', false],
    ['reversed pair', 'a\udc00\ud800b', false],
  ])('%s', (_n, text, ok) => {
    expect(NO_CONTROL_CHARS.test(text)).toBe(ok);
  });
});
