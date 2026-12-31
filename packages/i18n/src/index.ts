import en from './locales/en.json';
import nd from './locales/nd.json';
import sn from './locales/sn.json';

export { officialRole, refereeSigned } from './officials';
export { clockWords, periodName, type PeriodRules } from './periods';

export type Locale = 'en' | 'sn' | 'nd';
export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'sn', 'nd'] as const;
export const DEFAULT_LOCALE: Locale = 'en';

export type TranslateParams = Record<string, string | number>;
export type Translator = (key: string, params?: TranslateParams) => string;

const catalogs: Record<Locale, Record<string, string>> = { en, sn, nd };

export function isLocale(value: string): value is Locale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

const warned = new Set<string>();

/** Test-only: clears the warn-once memory. */
export function resetMissingKeyWarnings(): void {
  warned.clear();
}

function warnMissing(key: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  (globalThis as { console?: { warn(msg: string): void } }).console?.warn(
    `[i18n] missing translation key: ${key}`,
  );
}

function lookup(locale: Locale, key: string): string | undefined {
  const catalog = catalogs[locale];
  return Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : undefined;
}

export function createTranslator(locale: Locale): Translator {
  // Defend against an unchecked locale (e.g. from a URL) at runtime.
  const active: Locale = isLocale(locale) ? locale : DEFAULT_LOCALE;
  return (key, params) => {
    const template = lookup(active, key) ?? lookup(DEFAULT_LOCALE, key);
    if (template === undefined) {
      warnMissing(key);
      return key;
    }
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
      const value = params?.[name];
      return value === undefined ? match : String(value);
    });
  };
}
