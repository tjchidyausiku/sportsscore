import { localParts } from '@ss/core';
import { expect, type Browser, type Page } from '@playwright/test';
import type {
  CompetitionView,
  DivisionView,
  FixtureView,
  Org,
  SeasonView,
  TeamView,
} from '@ss/sdk';
import { rawRequest, siteHost, type TestUser } from './helpers';

/** A real 1x1 PNG. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const DAY = 24 * 60 * 60 * 1000;
const SCREENSHOTS = process.env.SITE_SCREENSHOTS;

/** Full-page pictures at phone and desktop width, for a person to look at. Off unless asked for. */
export async function picture(page: Page, name: string) {
  if (!SCREENSHOTS) return;
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: `${SCREENSHOTS}/${name}-${width}.png`, fullPage: true });
  }
}

export const expectNoSidewaysScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth - clientWidth;
    }),
  ).toBe(0);

/** The date `days` from today in the organisation's zone, YYYY-MM-DD. */
export const dayFromNow = (org: Org, days: number) =>
  localParts(new Date(Date.now() + days * DAY), org.timezone).date;

export interface League {
  competition: CompetitionView;
  season: SeasonView;
  division: DivisionView;
  teams: TeamView[];
  /** A match `days` from today (negative: past), at 15:00 or `time` in the organisation's zone. */
  match: (home: number, away: number, days: number, time?: string) => Promise<FixtureView>;
  /** The same, already played. */
  played: (home: number, away: number, days: number, score: [number, number]) => Promise<void>;
  /** Waits until the worker has computed the table. */
  tableReady: () => Promise<void>;
}

/** A competition whose season contains today, with one division of the named teams. */
export async function league(
  owner: TestUser,
  org: Org,
  names: string[],
  title: string,
): Promise<League> {
  const { api } = owner;
  const day = (days: number) => dayFromNow(org, days);
  const teams: TeamView[] = [];
  for (const name of names) {
    teams.push(await api.teams.create(org.id, { name, sport: 'football', gender: 'MEN' }));
  }
  const competition = await api.competitions.create(org.id, { name: title, sport: 'football' });
  const season = await api.competitions.createSeason(org.id, competition.id, {
    name: 'This season',
    startsOn: day(-100),
    endsOn: day(100),
  });
  const division = await api.competitions.createDivision(org.id, season.id, {
    name: 'Division One',
  });
  await api.competitions.setEntries(
    org.id,
    division.id,
    teams.map((t) => t.id),
  );
  let round = 0;
  const match: League['match'] = (home, away, days, time = '15:00') =>
    api.fixtures.create(org.id, division.id, {
      round: ++round,
      homeTeamId: teams[home]!.id,
      awayTeamId: teams[away]!.id,
      kickoffDate: day(days),
      kickoffTime: time,
    });
  return {
    competition,
    season,
    division,
    teams,
    match,
    played: async (home, away, days, [h, a]) => {
      const fixture = await match(home, away, days);
      await api.fixtures.setResult(org.id, fixture.id, { home: { score: h }, away: { score: a } });
    },
    tableReady: () =>
      expect
        .poll(
          async () => {
            const { tables, stale } = await api.standings.get(org.id, division.id);
            return tables !== null && !stale;
          },
          { timeout: 30_000 },
        )
        .toBe(true),
  };
}

export const publish = (owner: TestUser, org: Org) =>
  owner.api.site.update(org.id, { published: true });
export const section = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true });

/** One request for a page of the site. */
export const get = (org: Org, path: string) => rawRequest(siteHost(org.slug), path);

/** Runs `use` with a page of a browser that has JavaScript turned off. */
export async function withoutScripts(browser: Browser, use: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    await use(await context.newPage());
  } finally {
    await context.close();
  }
}
