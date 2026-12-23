import 'server-only';
import { createTranslator, DEFAULT_LOCALE, isLocale, type Locale, type Translator } from '@ss/i18n';
import { notFound } from 'next/navigation';

/** Resolves the `[locale]` route param (404 for unsupported ones) and its translator. */
export async function localeParams(
  params: Promise<{ locale: string }>,
): Promise<{ locale: Locale; t: Translator }> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return { locale, t: createTranslator(locale) };
}

/** The language of a public site and its translator: English when we don't have the site's own. */
export function siteText(site: { defaultLocale: string }): { locale: Locale; t: Translator } {
  const locale = isLocale(site.defaultLocale) ? site.defaultLocale : DEFAULT_LOCALE;
  return { locale, t: createTranslator(locale) };
}
