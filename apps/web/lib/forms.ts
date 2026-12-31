import 'server-only';
import { isLocale, type Locale } from '@ss/i18n';
import { ApiError, type SideResult } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { equationProblem, type EquationProblem } from './equations';

/** What the person should know before a match is changed, and what the form sends back then. */
export interface MatchQuestion {
  /** Who scores the match on a phone, '' for a name that is not known; empty for nobody. */
  scorers: string[];
  /** The answer "yes", for these scorers only. */
  confirm: string;
  /** The result is not the one that the person saw. */
  changed: boolean;
  /** The stored result, which they see now: see `seenResult`. */
  seen: string;
  home: SideResult | null;
  away: SideResult | null;
  /** What the change removes. */
  loses: MatchLosses;
  /** How many entries two teams still disagree about. */
  openFlags: number;
}

/** The first three only for saving a typed result over the stored one: false otherwise. */
export interface MatchLosses {
  /** The stored result was worked out from the match events. */
  events: boolean;
  /** With it came player statistics: only players in a lineup have them. */
  stats: boolean;
  /** Names that were typed on the phone, other than the referee's. */
  signOffs: boolean;
  /** What the referee signed. Unlike the first three, for every change. */
  referee: boolean;
  /** The signatures of the teams by account, or the confirmation of the league. */
  agreement: 'signed' | 'league' | null;
}

/** What a form action hands back: an error key and the typed values, so a failed save keeps them. */
export interface FormState {
  error?: string;
  values?: Record<string, string>;
  /** Set with `equations.invalid`: which column's equation fails, and where. */
  problem?: EquationProblem;
  /** Set by an action that stays on its page, once it has saved. */
  saved?: boolean;
  /** Set instead of changing a match, when that would undo something: see `changeMatch`. */
  question?: MatchQuestion;
  /** Set instead of doing something that has to be asked first. */
  asks?: boolean;
  /** The inputs the API refused, so each can show its own message. */
  invalidFields?: string[];
}

/** The state of a form that sets a list of teams: a failed save hands back the ticked team ids. */
export interface EntriesState extends Pick<FormState, 'error'> {
  teamIds?: string[];
}

/** The invitation form's state. */
export interface InviteState extends Pick<FormState, 'error' | 'values'>, EntriesState {}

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

/**
 * The new state of a checkbox, or undefined when it is as the page drew it (the
 * form's `<name>Was` field), so that saving an old page leaves the setting alone.
 */
export function changedCheckbox(values: Record<string, string>, name: string): boolean | undefined {
  const checked = name in values;
  return checked === (values[`${name}Was`] === 'on') ? undefined : checked;
}

/**
 * The same for any other input: what was submitted, or undefined when it is as
 * the form was filled (`<name>Was`).
 */
export function changedValue(values: Record<string, string>, name: string): string | undefined {
  // A browser may send a text area's line breaks differently from a hidden input's.
  const lines = (value: string | undefined) => value?.replace(/\r\n?/g, '\n');
  return lines(values[name]) === lines(values[`${name}Was`]) ? undefined : values[name];
}

/** `changedValue` for an optional field: null when it was cleared. */
export function changedOrNull(
  values: Record<string, string>,
  name: string,
): string | null | undefined {
  const value = changedValue(values, name);
  return value === undefined ? undefined : blankToNull(value);
}

export function oneOf<T extends string>(value: string | undefined, list: readonly T[]): T | null {
  return (list as readonly string[]).includes(value ?? '') ? (value as T) : null;
}

/**
 * Runs an API call for a form and keeps its result. An API error comes back as
 * form state (an expired session goes to login). Anything else is a bug and is
 * rethrown.
 */
export async function attemptWith<T>(
  locale: Locale,
  values: Record<string, string>,
  call: () => Promise<T>,
): Promise<{ result: T } | { failed: FormState }> {
  try {
    return { result: await call() };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) redirect(`/${locale}/login`);
      const problem = err.message === 'equations.invalid' ? equationProblem(err.details) : null;
      return { failed: { error: err.message, values, ...(problem ? { problem } : {}) } };
    }
    throw err;
  }
}

/** Like `attemptWith`, for a call whose result is not needed: null when it worked. */
export async function attempt(
  locale: Locale,
  values: Record<string, string>,
  call: () => Promise<unknown>,
): Promise<FormState | null> {
  const outcome = await attemptWith(locale, values, call);
  return 'failed' in outcome ? outcome.failed : null;
}

/**
 * Like `attempt`, and a refused validation also names the inputs at fault: each
 * of the API's messages starts with the property it is about.
 */
export async function attemptFields(
  locale: Locale,
  values: Record<string, string>,
  fields: readonly string[],
  call: () => Promise<unknown>,
): Promise<FormState | null> {
  let details: unknown;
  const failed = await attempt(locale, values, () =>
    call().catch((err: unknown) => {
      if (err instanceof ApiError) details = err.details;
      throw err;
    }),
  );
  if (!failed || !Array.isArray(details)) return failed;
  const messages: unknown[] = details;
  const invalidFields = fields.filter((field) =>
    messages.some((message) => typeof message === 'string' && message.startsWith(`${field} `)),
  );
  return { ...failed, invalidFields };
}

export const invalid = (values: Record<string, string>): FormState => ({
  error: 'errors.validation',
  values,
});
