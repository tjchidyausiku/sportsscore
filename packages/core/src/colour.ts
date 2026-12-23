const HEX_COLOUR = /^#[0-9a-f]{6}$/;

/** `#rrggbb` in lower case: the only colour form allowed to reach a style. */
export function isHexColour(v: string): boolean {
  return HEX_COLOUR.test(v);
}

/** WCAG 2 relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const channel = (at: number): number => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Black or white text on a `#rrggbb` background, whichever has the higher WCAG contrast. */
export function textOn(hex: string): '#000000' | '#ffffff' {
  const l = luminance(hex);
  const onBlack = (l + 0.05) / 0.05;
  const onWhite = 1.05 / (l + 0.05);
  return onBlack >= onWhite ? '#000000' : '#ffffff';
}
