import { createTranslator } from '@ss/i18n';
import type { PublicFixture, PublicStandings, PublicTimelineEvent } from '@ss/sdk';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FixtureList } from '../components/site/FixtureList';
import { Lineups } from '../components/site/Lineups';
import { MatchStatus } from '../components/site/MatchStatus';
import { StandingsTable } from '../components/site/StandingsTable';
import { Timeline } from '../components/site/Timeline';
import { fixture, team } from './site-fixtures';

const t = createTranslator('en');
/** The text of a component, tags taken as spaces. */
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

describe('Timeline', () => {
  const event = (change: Partial<PublicTimelineEvent>): PublicTimelineEvent => ({
    type: 'goal',
    labelKey: 'sports.football.action.goal',
    side: 'home',
    minute: 12,
    added: 0,
    player: null,
    secondaryPlayer: null,
    ...change,
  });
  const show = (change: Partial<PublicTimelineEvent>) =>
    text(
      renderToStaticMarkup(
        createElement(Timeline, { events: [event(change)], home: 'Home FC', away: 'Away FC', t }),
      ),
    );
  const [a, b] = [
    { id: 'a', name: 'Ann' },
    { id: 'b', name: 'Bea' },
  ];

  it('shows an event with its team, and players only when they are named', () => {
    expect(show({ player: a, secondaryPlayer: b })).toBe("12' Goal · Ann, assist: Bea Home FC");
    expect(show({ secondaryPlayer: b })).toBe("12' Goal · assist: Bea Home FC");
    expect(show({ side: 'away' })).toBe("12' Goal Away FC");
  });

  it('shows stoppage time as minutes added to the minute', () => {
    expect(show({ minute: 45, added: 3 })).toBe("45+3' Goal Home FC");
  });

  it('says who comes on for whom', () => {
    const sub = { type: 'substitution', labelKey: 'sports.football.action.substitution' };
    expect(show({ ...sub, player: a, secondaryPlayer: b })).toContain(
      'Substitution · on: Bea, off: Ann',
    );
    expect(show({ ...sub, player: a })).toContain('Substitution · off: Ann Home');
    expect(show(sub)).toBe("12' Substitution Home FC");
  });

  it('has a neutral word for an event that the sport no longer has', () => {
    expect(show({ labelKey: null, player: a, secondaryPlayer: b })).toBe(
      "12' Event · Ann, Bea Home FC",
    );
  });
});

describe('Lineups', () => {
  it('calls a player without a name "Player", and says when one side has no lineup', () => {
    const html = renderToStaticMarkup(
      createElement(Lineups, {
        lineups: {
          home: [
            { player: null, starter: true, shirtNumber: 1, position: 'GK' },
            { player: { id: 'a', name: 'Ann' }, starter: false, shirtNumber: null, position: null },
          ],
          away: [],
        },
        home: 'Home FC',
        away: 'Away FC',
        sport: 'football',
        t,
      }),
    );
    expect(text(html)).toBe(
      'Home FC Number 1 Player Goalkeeper Substitutes Ann Away FC No lineup has been entered.',
    );
  });
});

describe('FixtureList', () => {
  const show = (change: Parameters<typeof fixture>[0]) =>
    text(
      renderToStaticMarkup(
        createElement(FixtureList, {
          fixtures: [fixture(change)],
          timezone: 'Africa/Harare',
          locale: 'en',
          t,
        }),
      ),
    );

  it.each([
    ['LIVE', 'Live'],
    ['POSTPONED', 'Postponed'],
    ['CANCELLED', 'Cancelled'],
    ['ABANDONED', 'Abandoned'],
  ] as const)('labels %s', (status, label) => {
    expect(show({ status })).toMatch(new RegExp(`^Thu 24 Dec 2026 · 00:30 ${label} `));
  });

  const live = {
    home: 1,
    away: 2,
    period: 2,
    running: true,
    periodEnded: false,
    elapsedMs: 60_000,
    asOf: '2026-12-23T22:30:00.000Z',
  };
  it.each([
    ['in play', {}, 'football', 'Live, 2nd half'],
    ['paused', { running: false }, 'football', 'Live, 2nd half'],
    [
      'at a break',
      { period: 1, running: false, periodEnded: true },
      'football',
      'Live, 1st half ended',
    ],
    ['in extra time', { period: 3 }, 'football', 'Live, Extra time'],
    ['in quarters', {}, 'netball', 'Live, Quarter 2'],
    ['without a clock', { period: 0, running: false }, 'football', 'Live'],
    ['of a sport no longer known', {}, 'chess', 'Live'],
  ])('shows the score of a match %s, and how far it is', (_, change, sport, label) => {
    expect(show({ status: 'LIVE', sport, live: { ...live, ...change } })).toMatch(
      new RegExp(`· 00:30 ${label} D Dynamos 1 H Highlanders 2 `),
    );
  });

  it('shows no loser while the match is on, and no score without one', () => {
    const html = renderToStaticMarkup(
      createElement(FixtureList, {
        fixtures: [fixture({ status: 'LIVE', live })],
        timezone: 'Africa/Harare',
        locale: 'en',
        t,
      }),
    );
    expect(html.match(/tabular-nums font-bold/g)).toHaveLength(2);
    expect(show({ status: 'LIVE' })).toContain('Live D Dynamos H Highlanders');
  });

  it('says a result is awaited only after kickoff, and nothing about a finished match', () => {
    expect(show({ kickoffAt: '2020-01-01T10:00:00Z' })).toContain('Awaiting result');
    expect(show({ kickoffAt: '2999-01-01T10:00:00Z' })).not.toMatch(/Awaiting|Scheduled/);
    const [homeResult, awayResult] = [{ score: 2 }, { score: 0 }];
    const done = show({ status: 'COMPLETED', homeResult, awayResult });
    expect(done).toMatch(/Dynamos 2 .*Highlanders 0/);
    expect(done).not.toMatch(/Awaiting|Completed/);
  });

  const done = {
    ...{ status: 'COMPLETED' as const, homeResult: { score: 2 }, awayResult: { score: 0 } },
  };

  it('a list says "Provisional" in words, with the status for screen readers, and no other word', () => {
    expect(show({ ...done, verification: 'provisional' })).toContain(
      '· 00:30 Full time, Provisional D Dynamos 2',
    );
    for (const verification of ['confirmed', null] as const) {
      expect(show({ ...done, verification })).toContain('· 00:30 D Dynamos 2');
    }
  });

  it('an old cached match without the field shows no label', () => {
    const old: Partial<PublicFixture> = fixture(done);
    delete old.verification;
    const later = { ...old, verification: 'appealed' };
    for (const match of [old, later] as unknown as PublicFixture[]) {
      for (const detailed of [true, false]) {
        const props = { fixture: match, detailed, t };
        expect(renderToStaticMarkup(createElement(MatchStatus, props))).toBe('');
      }
    }
  });

  it('the page of a match says both words next to "Full time", in one neutral look', () => {
    const status = (verification: PublicFixture['verification']) =>
      renderToStaticMarkup(
        createElement(MatchStatus, {
          fixture: fixture({ ...done, verification }),
          detailed: true,
          t,
        }),
      );
    expect(text(status('provisional'))).toBe('Full time · Provisional');
    expect(text(status('confirmed'))).toBe('Full time · Confirmed');
    expect(status(null)).toBe('');
    // Colour carries none of it.
    const look = (html: string) => /class="([^"]*)"/.exec(html)?.[1];
    expect(look(status('provisional'))).toBe(look(status('confirmed')));
  });

  it.each(['CANCELLED', 'ABANDONED', 'POSTPONED'] as const)(
    'awaits no result of a match that is %s, even after kickoff',
    (status) => {
      expect(show({ status, kickoffAt: '2020-01-01T10:00:00Z' })).not.toContain('Awaiting');
    },
  );

  it('links to the match, naming its teams for screen readers', () => {
    expect(show({})).toMatch(/Match details Dynamos v Highlanders$/);
  });
});

describe('StandingsTable', () => {
  const row = (teamId: string, teamName: string) => ({
    position: 1,
    teamId,
    teamName,
    values: { P: 1, F: 2, PTS: 3 },
    form: [],
    streak: '',
  });
  const column = (key: string) => ({
    key,
    labelKey: `sports.football.column.${key}`,
    format: 'int' as const,
  });
  const standings = (change: Partial<PublicStandings> = {}): PublicStandings => {
    const rows = [row('h', 'Dynamos'), row('a', 'Highlanders')];
    return {
      division: {
        id: 'd',
        name: 'One',
        seasonName: '2026',
        competitionName: 'Cup',
        sport: 'football',
      },
      columns: ['P', 'F', 'PTS'].map(column),
      tables: { overall: rows, home: rows, away: rows },
      computedAt: null,
      includesProvisional: false,
      teams: [team('h', 'Dynamos'), team('a', 'Highlanders')],
      adjustments: [],
      ...change,
    };
  };
  const html = (
    change: Partial<PublicStandings>,
    props: Partial<Parameters<typeof StandingsTable>[0]> = {},
  ) =>
    renderToStaticMarkup(
      createElement(StandingsTable, { standings: standings(change), view: 'overall', t, ...props }),
    );
  const change = (column: string, ...deltas: number[]) => ({
    adjustments: deltas.map((delta) => ({ teamId: 'h', column, delta })),
  });

  it.each([
    ['PTS', [-3], '3 points deducted'],
    ['PTS', [3], '3 points added'],
    ['PTS', [-1], '1 point deducted'],
    ['PTS', [-3, -3, 1], '5 points deducted'],
    ['F', [-2], '−2 Goals for'],
    ['F', [2], '+2 Goals for'],
  ] as const)('%s %j: %s', (column, deltas, words) => {
    expect(text(html(change(column, ...deltas)))).toContain(`Dynamos ${words} 1 2 3`);
  });

  it('does not mention changes that cancel out, nor any in the home and away tables', () => {
    expect(text(html(change('PTS', 2, -2)))).not.toMatch(/added|deducted/);
    expect(text(html(change('PTS', -3), { view: 'home' }))).not.toContain('deducted');
  });

  it('says below it when provisional results count, and only then', () => {
    const NOTE = 'Includes provisional results';
    for (const compact of [true, false]) {
      expect(text(html({ includesProvisional: true }, { compact }))).toMatch(
        new RegExp(`Highlanders .*${NOTE}`),
      );
      expect(text(html({}, { compact }))).not.toContain(NOTE);
      // An answer that was kept from before.
      expect(text(html({ includesProvisional: undefined }, { compact }))).not.toContain(NOTE);
    }
    expect(text(html({ includesProvisional: true, tables: null }))).not.toContain(NOTE);
  });

  it('says so when there is no table yet', () => {
    expect(text(html({ tables: null }))).toBe('The table has not been calculated yet.');
  });

  it('links only the teams that have a page', () => {
    expect(html({}, { linked: new Set(['h']) }).match(/href="[^"]*"/g)).toEqual([
      'href="/teams/h"',
    ]);
  });

  it('has a caption, scopes and full column names', () => {
    const markup = html({});
    expect(markup).toContain('<caption class="sr-only">Cup, 2026, One: Overall</caption>');
    expect(markup).toMatch(/<th scope="col"[^>]*><span aria-hidden="true">F<\/span>/);
    expect(markup).toContain('<span class="sr-only">Goals for</span>');
    expect(markup.match(/scope="row"/g)).toHaveLength(2);
  });
});
