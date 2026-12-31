/** The code that lets somebody record for one team in one match. No I, L, O, 0 or 1. */
export const MATCH_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MATCH_CODE_LENGTH = 8;

const CODE = new RegExp(`^[${MATCH_CODE_ALPHABET}]{${MATCH_CODE_LENGTH}}$`, 'i');

/** The code as somebody typed it: small letters, spaces and hyphens do. Null when it is none. */
export function parseMatchCode(typed: string): string | null {
  // Phones make other dashes of a hyphen.
  const code = typed.replace(/[\s\u2010-\u2015-]/g, '');
  return CODE.test(code) ? code.toUpperCase() : null;
}

/** `ABCD-2345`: easier to read out and to type. */
export const formatMatchCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;
