import 'server-only';
import { createTranslator, isLocale, type Locale, type Translator } from '@ss/i18n';
import { notFound } from 'next/navigation';

/** Resolves the `[locale]` route param (404 for unsupported ones) and its translator. */
export async function localeParams(
  params: Promise<{ locale: string }>,
): Promise<{ locale: Locale; t: Translator }> {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return { locale, t: createTranslator(locale) };
}
