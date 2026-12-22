import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  createTranslator,
  isLocale,
  resetMissingKeyWarnings,
} from '../src';

describe('i18n', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetMissingKeyWarnings();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('exposes locales', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'sn', 'nd']);
    expect(DEFAULT_LOCALE).toBe('en');
  });

  it('SUPPORTED_LOCALES is readonly (type-level; checked by typecheck)', () => {
    const mutate = () => {
      // @ts-expect-error SUPPORTED_LOCALES is `readonly Locale[]`
      SUPPORTED_LOCALES.push('en');
    };
    expect(typeof mutate).toBe('function');
  });

  it('interpolates params', () => {
    expect(createTranslator('en')('dashboard.welcome', { name: 'Rudo' })).toBe('Welcome, Rudo');
  });

  it('leaves placeholder when param missing', () => {
    expect(createTranslator('en')('dashboard.welcome')).toBe('Welcome, {name}');
  });

  it('uses the locale string when present', () => {
    expect(createTranslator('sn')('auth.login')).toBe('Pinda');
    expect(createTranslator('nd')('auth.register')).toBe('Bhalisa');
  });

  it('falls back to en for keys missing in sn/nd without warning', () => {
    expect(createTranslator('sn')('auth.password')).toBe('Password');
    expect(createTranslator('nd')('dashboard.welcome', { name: 'Thabo' })).toBe('Welcome, Thabo');
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns the key and warns once for keys missing everywhere', () => {
    const t = createTranslator('en');
    expect(t('nope.key')).toBe('nope.key');
    expect(t('nope.key')).toBe('nope.key');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('isLocale validates unknown values', () => {
    expect(isLocale('sn')).toBe(true);
    expect(isLocale('fr')).toBe(false);
    expect(isLocale('')).toBe(false);
    expect(isLocale('constructor')).toBe(false);
  });

  it('uses unambiguous labels for football goals and league points columns', () => {
    const t = createTranslator('en');
    expect(t('sports.football.column.F')).toBe('Goals for');
    expect(t('sports.football.column.A')).toBe('Goals against');
    expect(t('sports.rugby.column.PTS')).toBe('League points');
    expect(t('sports.basketball.column.PTS')).toBe('League points');
  });
});
