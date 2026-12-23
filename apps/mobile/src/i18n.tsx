import { createTranslator, DEFAULT_LOCALE, isLocale, type Locale, type Translator } from '@ss/i18n';
import { getLocales, useLocales } from 'expo-localization';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/** `system` follows the phone. */
export type LanguageChoice = 'system' | Locale;

interface I18n {
  t: Translator;
  locale: Locale;
  choice: LanguageChoice;
  /** Rejects when the choice could not be saved; it counts until the app ends then. */
  setChoice(choice: LanguageChoice): Promise<void>;
}

type PhoneLocales = readonly { languageCode: string | null }[];

/** The first of the phone's languages that the app has. */
function phoneLocale(locales: PhoneLocales): Locale {
  for (const { languageCode } of locales) {
    if (languageCode && isLocale(languageCode)) return languageCode;
  }
  return DEFAULT_LOCALE;
}

/** For what is shown when the app cannot start. */
export const phoneTranslator = (): Translator => createTranslator(phoneLocale(getLocales()));

const Context = createContext<I18n | null>(null);

export function I18nProvider(props: {
  initial: LanguageChoice;
  onChoice: (choice: LanguageChoice) => Promise<void>;
  children: ReactNode;
}) {
  const { initial, onChoice, children } = props;
  const [choice, setChoice] = useState(initial);
  const phone = phoneLocale(useLocales());
  const locale = choice === 'system' ? phone : choice;
  const value = useMemo<I18n>(
    () => ({
      t: createTranslator(locale),
      locale,
      choice,
      setChoice(next) {
        setChoice(next);
        return onChoice(next);
      },
    }),
    [locale, choice, onChoice],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('useI18n needs an I18nProvider');
  return value;
}

/** Day first, as in Southern Africa; other languages follow their own locale. */
const tag = (locale: Locale): string => (locale === 'en' ? 'en-GB' : locale);

/** Kept, as formatters are slow to make and a list needs one for every row. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(kind: string, locale: Locale, options: Intl.DateTimeFormatOptions) {
  const key = `${kind} ${locale}`;
  const made = formatters.get(key) ?? new Intl.DateTimeFormat(tag(locale), options);
  formatters.set(key, made);
  return made;
}

/** A calendar date (YYYY-MM-DD): "Sun 27 Dec". */
export const writeDate = (locale: Locale, date: string): string =>
  formatter('date', locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(',', '');

/** A calendar date (YYYY-MM-DD) that stands on its own: "27 December 2026". */
export const writeFullDate = (locale: Locale, date: string): string =>
  formatter('full', locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(`${date}T12:00:00Z`),
  );

/** A moment in the phone's own time: "23 Dec, 14:05". */
export const writeMoment = (locale: Locale, at: number): string =>
  new Intl.DateTimeFormat(tag(locale), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(at));
