import { describe, expect, it } from 'vitest';
import { buildCalendar, type CalendarEvent } from '../src';

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  uid: 'fixture-abc@sportsscore',
  start: new Date('2026-07-04T13:00:00.000Z'),
  end: new Date('2026-07-04T15:00:00.000Z'),
  updatedAt: new Date('2026-06-01T08:30:15.456Z'),
  summary: 'Home v Away',
  status: 'CONFIRMED',
  ...over,
});

const build = (over: Partial<CalendarEvent> = {}, name = 'League'): string =>
  buildCalendar({ name, events: [event(over)] });

/** The content lines, unfolded. */
const lines = (ics: string): string[] => ics.replace(/\r\n /g, '').split('\r\n').slice(0, -1);

const value = (ics: string, property: string): string | undefined =>
  lines(ics)
    .find((l) => l.startsWith(`${property}:`))
    ?.slice(property.length + 1);

describe('buildCalendar', () => {
  it('writes a whole calendar', () => {
    const ics = build({ location: 'Rufaro', description: 'Cup', url: 'https://x.test/m/1' });
    expect(lines(ics)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Sports Score//Calendar//EN',
      'CALSCALE:GREGORIAN',
      'X-WR-CALNAME:League',
      'NAME:League',
      'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
      'BEGIN:VEVENT',
      'UID:fixture-abc@sportsscore',
      'DTSTAMP:20260601T083015Z',
      'LAST-MODIFIED:20260601T083015Z',
      'DTSTART:20260704T130000Z',
      'DTEND:20260704T150000Z',
      'SUMMARY:Home v Away',
      'DESCRIPTION:Cup',
      'LOCATION:Rufaro',
      'URL:https://x.test/m/1',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
    ]);
  });

  it('ends every line in CRLF, with no other line break', () => {
    const ics = build({ summary: 'a\nb', description: 'c\r\nd' });
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('escapes backslash, semicolon, comma and newlines in every text value', () => {
    const raw = 'Smith, Jones; Co\nX\\';
    const escaped = 'Smith\\, Jones\\; Co\\nX\\\\';
    const ics = build({ uid: raw, summary: raw, description: raw, location: raw }, raw);
    for (const p of ['UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'X-WR-CALNAME', 'NAME']) {
      expect(value(ics, p)).toBe(escaped);
    }
  });

  it.each(['\r\n', '\r', '\n', '\u0085', '\u2028', '\u2029'])(
    'turns the newline %j into \\n, so it cannot start a property',
    (newline) => {
      const hostile = `a${newline}ATTENDEE:x`;
      const ics = build(
        { uid: hostile, summary: hostile, location: hostile, url: hostile },
        hostile,
      );
      expect(value(ics, 'SUMMARY')).toBe('a\\nATTENDEE:x');
      expect(value(ics, 'UID')).toBe('a\\nATTENDEE:x');
      expect(value(ics, 'NAME')).toBe('a\\nATTENDEE:x');
      expect(value(ics, 'URL')).toBe('aATTENDEE:x');
      expect(lines(ics).some((l) => l.startsWith('ATTENDEE'))).toBe(false);
    },
  );

  it('removes other control characters', () => {
    expect(value(build({ summary: 'a\u0000b\tc\u000bd\u007fe\u009ff' }), 'SUMMARY')).toBe('abcdef');
  });

  it('folds at 75 octets without splitting a character', () => {
    const summary = 'é'.repeat(80) + '⚽🏉'.repeat(40) + 'x'.repeat(200);
    const ics = build({ summary }, summary);
    const physical = ics.split('\r\n');
    for (const line of physical) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
      // A split surrogate pair would not survive UTF-8.
      expect(Buffer.from(line, 'utf8').toString('utf8')).toBe(line);
    }
    expect(physical.filter((l) => l.startsWith(' ')).length).toBeGreaterThan(5);
    expect(value(ics, 'SUMMARY')).toBe(summary);
    expect(value(ics, 'NAME')).toBe(summary);
  });

  it('folds only past 75 octets, the leading space included', () => {
    const fits = 'x'.repeat(75 - 'SUMMARY:'.length);
    expect(build({ summary: fits })).toContain(`SUMMARY:${fits}\r\nSTATUS`);
    const long = 'x'.repeat(75 - 'SUMMARY:'.length + 75);
    expect(build({ summary: long })).toContain(
      `SUMMARY:${fits}\r\n ${'x'.repeat(74)}\r\n x\r\nSTATUS`,
    );
  });

  it('writes times in UTC, ending in Z', () => {
    const ics = build();
    for (const p of ['DTSTART', 'DTEND', 'DTSTAMP', 'LAST-MODIFIED']) {
      expect(value(ics, p)).toMatch(/^\d{8}T\d{6}Z$/);
    }
  });

  it('gives the same output for the same input', () => {
    expect(build()).toBe(build());
  });

  it('is still a calendar without events', () => {
    const all = lines(buildCalendar({ name: 'Empty', events: [] }));
    expect(all).toEqual(expect.arrayContaining(['VERSION:2.0', 'NAME:Empty']));
    expect(all.some((l) => l.startsWith('PRODID:'))).toBe(true);
    expect([all[0], all[all.length - 1]]).toEqual(['BEGIN:VCALENDAR', 'END:VCALENDAR']);
    expect(all).not.toContain('BEGIN:VEVENT');
  });
});
