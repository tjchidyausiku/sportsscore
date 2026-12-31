import { createTranslator, SUPPORTED_LOCALES } from '@ss/i18n';
import { describe, expect, it } from 'vitest';
import { buildMessage, type MessageMatch } from '../src/notify/message';

const match: MessageMatch = {
  home: 'Dynamos',
  away: 'CAPS {home}',
  score: { home: 2, away: 1 },
  period: 1,
  periodCount: 2,
  provisional: false,
  scored: { labelKey: 'sports.rugby.action.try', minute: { minute: 40, added: 3 } },
};
const title = (period: number, periodCount: number) =>
  buildMessage('periodEnd', { ...match, period, periodCount }, 'en').title;

describe('buildMessage', () => {
  it('says how the points came, and when', () => {
    expect(buildMessage('score', match, 'en')).toEqual({
      title: 'Try!',
      body: "Dynamos 2–1 CAPS {home} (40+3')",
    });
    expect(buildMessage('score', { ...match, scored: null }, 'en')).toEqual({
      title: 'New score',
      body: 'Dynamos 2–1 CAPS {home}',
    });
  });

  it('names the period that ended', () => {
    expect(title(1, 2)).toBe('Half-time');
    expect(title(2, 2)).toBe('End of normal time');
    expect(title(3, 2)).toBe('End of extra time 1');
    expect(title(4, 4)).toBe('End of quarter 4');
    expect(title(6, 4)).toBe('End of extra time 2');
    expect(title(2, 3)).toBe('End of period 2');
  });

  it('the full-time message says provisional', () => {
    const body = 'Dynamos 2–1 CAPS {home}';
    expect(buildMessage('fullTime', match, 'en')).toEqual({ title: 'Full time', body });
    const provisional = { ...match, provisional: true };
    expect(buildMessage('fullTime', provisional, 'en')).toEqual({
      title: 'Full time (provisional)',
      body,
    });
    for (const locale of SUPPORTED_LOCALES) {
      const { title } = buildMessage('fullTime', provisional, locale);
      expect(title).toMatch(/\S/);
      expect(title).not.toMatch(/notifications\.|[{}]/);
      expect(title).not.toBe(buildMessage('fullTime', match, locale).title);
    }
  });

  it('is short and complete in every language', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const kind of ['lineups', 'kickoff', 'score', 'periodEnd', 'fullTime'] as const) {
        const { title, body } = buildMessage(kind, { ...match, away: 'CAPS' }, locale);
        expect(title.length).toBeLessThanOrEqual(40);
        expect(`${title} ${body}`).not.toMatch(/[{}]|notifications\./);
        expect(body).toContain('Dynamos');
        expect(body).toContain('CAPS');
        if (kind !== 'score' && locale !== 'en') {
          expect(title).not.toBe(buildMessage(kind, match, 'en').title);
        }
      }
    }
    expect(createTranslator('en')('notifications.kickoff')).toBe('The match has started');
  });
});
