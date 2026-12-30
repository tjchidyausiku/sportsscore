import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonLd, matchJsonLd } from '../lib/json-ld';
import { match, SITE, team } from './site-fixtures';

beforeEach(() => {
  vi.stubEnv('WEB_ORIGIN', 'https://app.example.com');
  vi.stubEnv('SITE_DOMAIN', 'example.com');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('jsonLd', () => {
  it('cannot end its script tag, and parses back to the same value', () => {
    const value = { n: '</script><script>alert(1)</script>', o: '<!-- & \u2028\u2029 "é"' };
    const text = jsonLd(value);
    expect(text).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(text)).toEqual(value);
  });
});

describe('matchJsonLd', () => {
  const url = 'https://harare.example.com/matches/f1';

  it('describes the match', () => {
    const venue = { name: 'Rufaro', address: 'Mbare, Harare', latitude: -17.8, longitude: 31 };
    expect(matchJsonLd(match({ venue }), SITE, url)).toEqual({
      '@context': 'https://schema.org',
      '@type': 'SportsEvent',
      name: 'Dynamos v Highlanders',
      url,
      startDate: '2026-12-23T22:30:00.000Z',
      eventStatus: 'https://schema.org/EventScheduled',
      homeTeam: { '@type': 'SportsTeam', name: 'Dynamos' },
      awayTeam: { '@type': 'SportsTeam', name: 'Highlanders' },
      location: { '@type': 'Place', name: 'Rufaro', address: 'Mbare, Harare' },
      organizer: {
        '@type': 'Organization',
        name: 'Harare League',
        url: 'https://harare.example.com/',
      },
    });
  });

  it.each([
    ['SCHEDULED', 'EventScheduled'],
    ['LIVE', 'EventScheduled'],
    ['COMPLETED', 'EventScheduled'],
    ['POSTPONED', 'EventPostponed'],
    ['CANCELLED', 'EventCancelled'],
    ['ABANDONED', 'EventCancelled'],
  ] as const)('%s is %s', (status, name) => {
    expect(matchJsonLd(match({ status }), SITE, url)).toMatchObject({
      eventStatus: `https://schema.org/${name}`,
    });
  });

  it('says nothing of the score of a live match', () => {
    const live = {
      home: 71,
      away: 72,
      period: 2,
      running: true,
      periodEnded: false,
      elapsedMs: 0,
      asOf: '2026-12-23T22:30:00.000Z',
    };
    const value = matchJsonLd(match({ status: 'LIVE', live }), SITE, url);
    expect(value).toEqual(matchJsonLd(match({ status: 'LIVE' }), SITE, url));
  });

  it('leaves out a missing venue and every player, and tells namesakes apart', () => {
    const player = { id: 'p1', name: 'Tendai Moyo' };
    const entry = { player, starter: true, shirtNumber: 9, position: 'FWD' };
    const goal = { type: 'goal', labelKey: null, side: 'home', minute: 3, added: 0 } as const;
    const value = matchJsonLd(
      match({
        away: { ...team('a', 'Dynamos'), gender: 'WOMEN' },
        lineups: { home: [entry], away: [] },
        timeline: [{ ...goal, player, secondaryPlayer: null }],
      }),
      SITE,
      url,
    );
    expect(value).toMatchObject({ name: 'Dynamos (Men) v Dynamos (Women)' });
    expect(value).not.toHaveProperty('location');
    expect(JSON.stringify(value)).not.toMatch(/Tendai|player/i);
  });
});
