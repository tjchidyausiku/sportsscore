import { isHexColour, textOn } from '@ss/core';

const DEFAULT_BRAND = '#047857';

/**
 * The style variables of a site's colour: a background and the text colour that
 * is readable on it. Never use `--brand` as a text colour: it may be pale.
 */
export function themeVars(primaryColor: string | null): Record<'--brand' | '--brand-text', string> {
  const brand = primaryColor && isHexColour(primaryColor) ? primaryColor : DEFAULT_BRAND;
  return { '--brand': brand, '--brand-text': textOn(brand) };
}
