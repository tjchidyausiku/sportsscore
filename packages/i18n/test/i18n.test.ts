import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  clockWords,
  createTranslator,
  isLocale,
  periodName,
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

  it('says in every language that a flag is taken back', () => {
    const say = (key: string) =>
      SUPPORTED_LOCALES.map((l) => createTranslator(l)(key, { action: 'A', team: 'B' }));
    for (const key of ['mobile.flag.takeBack', 'mobile.timeline.takeBack']) {
      expect(new Set(say(key)).size).toBe(3);
    }
    for (const text of say('mobile.timeline.takeBack')) expect(text).toMatch(/: A, B$/);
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

describe('periods in words', () => {
  const t = createTranslator('en');
  const halves = { periods: { count: 2 } };
  const quarters = { periods: { count: 4 } };

  it.each([
    [halves, 1, '1st half'],
    [halves, 2, '2nd half'],
    [halves, 3, 'Extra time'],
    [halves, 4, 'Extra time 2'],
    [quarters, 1, 'Quarter 1'],
    [quarters, 5, 'Extra time'],
    [{ periods: { count: 3 } }, 2, 'Period 2'],
  ])('%j, period %i: %s', (sport, period, words) => {
    expect(periodName(t, sport, period)).toBe(words);
  });

  it('tells a break and a pause from play', () => {
    const at = { period: 1, running: false, periodEnded: false };
    expect(clockWords(t, halves, { ...at, running: true })).toBe('1st half');
    expect(clockWords(t, halves, at)).toBe('1st half, paused');
    expect(clockWords(t, halves, { ...at, periodEnded: true })).toBe('1st half ended');
    expect(clockWords(t, halves, { ...at, period: 0 })).toBe('Not started');
  });
});
