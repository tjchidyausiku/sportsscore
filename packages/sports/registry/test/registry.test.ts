import { describe, expect, it } from 'vitest';
import { validateDefinition } from '@ss/sport-engine';
import { SPORTS } from '../src';
import en from '../../../i18n/src/locales/en.json';

const messages = en as Record<string, string>;
const nonEmpty = (k: string): boolean => {
  const v = Object.prototype.hasOwnProperty.call(messages, k) ? messages[k] : undefined;
  return typeof v === 'string' && v.trim().length > 0;
};

describe('SPORTS', () => {
  it('lists the four sports sorted by key', () => {
    expect(SPORTS.list().map((s) => s.key)).toEqual(['basketball', 'football', 'netball', 'rugby']);
  });

  it('gets by key and ignores untrusted keys', () => {
    expect(SPORTS.get('rugby')?.key).toBe('rugby');
    expect(SPORTS.get('constructor')).toBeUndefined();
    expect(SPORTS.get('__proto__')).toBeUndefined();
  });

  it('every definition validates', () => {
    for (const s of SPORTS.list()) expect(() => validateDefinition(s)).not.toThrow();
  });

  it('says how each sport times, announces and ranks its matches', () => {
    expect(
      SPORTS.list().map((s) => [s.key, s.version, s.clock, s.notify, s.leaders.map((l) => l.stat)]),
    ).toEqual([
      ['basketball', 2, 'down', 'periodEnd', ['points', 'rebounds', 'assists']],
      ['football', 2, 'up', 'everyScore', ['goals', 'assists']],
      ['netball', 2, 'down', 'periodEnd', ['goals', 'intercepts']],
      ['rugby', 2, 'up', 'everyScore', ['tries']],
    ]);
  });

  it('says which actions somebody on the bench can do too', () => {
    expect(
      SPORTS.list().map((s) => [s.key, s.actions.filter((a) => a.fromBench).map((a) => a.key)]),
    ).toEqual([
      ['basketball', ['foul']],
      ['football', ['yellowCard', 'redCard']],
      ['netball', []],
      ['rugby', ['yellowCard', 'redCard']],
    ]);
  });

  it('every labelKey, nameKey and side label resolves to a non-empty en string', () => {
    const missing: string[] = [];
    for (const s of SPORTS.list()) {
      const keys = [
        s.nameKey,
        ...s.positions.map((p) => p.labelKey),
        ...s.actions.map((a) => a.labelKey),
        ...s.leaders.map((l) => l.labelKey),
        ...s.table.columns.map((c) => c.labelKey),
        `sports.${s.key}.side.score`,
        ...s.sideFields.map((f) => `sports.${s.key}.side.${f}`),
      ];
      for (const k of keys) if (!nonEmpty(k)) missing.push(k);
    }
    expect(missing).toEqual([]);
  });
});
