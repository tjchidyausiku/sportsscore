import 'server-only';
import { isLocale, type Locale } from '@ss/i18n';
import { ApiError } from '@ss/sdk';
import { redirect } from 'next/navigation';

/** What a form action hands back: an error key and the typed values, so a failed save keeps them. */
export interface FormState {
  error?: string;
  values?: Record<string, string>;
}

export function langOf(locale: string): Locale {
  return isLocale(locale) ? locale : 'en';
}

/** Trimmed string fields of a submitted form. */
export function readForm(form: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (typeof value === 'string') values[name] = value.trim();
  }
  return values;
}

/** A blank field means "no value". */
export function blankToNull(value: string | undefined): string | null {
  return value ? value : null;
}

/** null for a blank field, NaN for something that is not a number. */
export function numberOrNull(value: string | undefined): number | null {
  if (!value) return null;
  return Number(value);
}

export function oneOf<T extends string>(value: string | undefined, list: readonly T[]): T | null {
  return (list as readonly string[]).includes(value ?? '') ? (value as T) : null;
}

/**
 * Runs an API call for a form. Resolves null when it worked; an API error
 * comes back as form state (an expired session goes to login). Anything else
 * is a bug and is rethrown.
 */
export async function attempt(
  locale: Locale,
  values: Record<string, string>,
  call: () => Promise<unknown>,
): Promise<FormState | null> {
  try {
    await call();
    return null;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) redirect(`/${locale}/login`);
      return { error: err.message, values };
    }
    throw err;
  }
}

export const invalid = (values: Record<string, string>): FormState => ({
  error: 'errors.validation',
  values,
});
