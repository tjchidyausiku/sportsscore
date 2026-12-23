import { Matches } from 'class-validator';

/** The single email normalisation rule, shared by register and login. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * No control characters and no `"`: isEmail lets a quoted local part hold line
 * breaks, markup and a second address, to which some mail servers deliver.
 */
const PLAIN_EMAIL = /^[^\p{Cc}\p{Cs}"]*$/u;

/** For every address that is stored to be mailed or shown. Not for login: old accounts must get in. */
export const PlainEmail = (): PropertyDecorator =>
  Matches(PLAIN_EMAIL, {
    message: '$property must not be a quoted address or contain control characters',
  });
