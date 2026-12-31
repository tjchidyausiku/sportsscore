import { palettes } from '@/theme';

function luminance(hex: string): number {
  const channel = (at: number) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

describe.each(Object.entries(palettes))('the %s colours', (_, c) => {
  it('can be read in bright sun', () => {
    // 7 to 1 is the stricter level of WCAG; 4.5 is for bold labels on a coloured ground.
    for (const ground of [c.background, c.surface]) {
      expect(contrast(c.text, ground)).toBeGreaterThanOrEqual(7);
      expect(contrast(c.muted, ground)).toBeGreaterThanOrEqual(7);
      expect(contrast(c.link, ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.control, ground)).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(c.onBrand, c.brand)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.onDanger, c.danger)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(c.onWarning, c.warning)).toBeGreaterThanOrEqual(7);
    expect(contrast(c.onError, c.error)).toBeGreaterThanOrEqual(7);
  });
});
