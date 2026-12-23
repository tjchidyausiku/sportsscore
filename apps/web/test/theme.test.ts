import { describe, expect, it } from 'vitest';
import { themeVars } from '../lib/theme';

describe('themeVars', () => {
  it('pairs the brand colour with readable text', () => {
    expect(themeVars('#fde047')).toEqual({ '--brand': '#fde047', '--brand-text': '#000000' });
    expect(themeVars('#1e3a8a')).toEqual({ '--brand': '#1e3a8a', '--brand-text': '#ffffff' });
  });

  it.each([null, '', 'red', '#FFF', '#12345', '#123456;color:red', 'url(x)'])(
    'falls back to the standard colour for %j',
    (colour) =>
      expect(themeVars(colour)).toEqual({ '--brand': '#047857', '--brand-text': '#ffffff' }),
  );
});
