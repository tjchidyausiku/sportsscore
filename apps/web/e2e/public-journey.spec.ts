import { expect, test, type Locator, type Page } from '@playwright/test';
import { leagueWithOwner, login, rawRequest, siteAddress, siteHost } from './helpers';
import { API_URL, SERVER_ENV } from './servers.cjs';
import { dayFromNow } from './site-helpers';

const NAMES = ['Dynamos FC', 'Highlanders FC', 'CAPS United', 'Ngezi Platinum'];

/** How long an unpublished site may linger: what the web server still remembers, and a margin. */
const GONE_WITHIN_MS = Number(SERVER_ENV.PUBLIC_CACHE_SECONDS) * 1000 + 2000;

const matches = (page: Page) => page.getByRole('main').locator('li:has(> div > time)');

/** `Team:points` per row of the first table on the page. */
const points = (scope: Page) => () =>
  scope
    .locator('table')
    .first()
    .evaluate((table) =>
      [...table.querySelectorAll('tbody tr')].map((row) => {
        const cell = row.querySelector('th')?.cloneNode(true) as HTMLElement;
        // Without the crest, which for a team without one is its initials.
        cell.querySelectorAll('[aria-hidden]').forEach((el) => el.remove());
        const name = cell.textContent?.trim();
        return `${name}:${row.lastElementChild?.textContent?.trim()}`;
      }),
    );

/** Reads the page again until it shows the worker's work. */
async function reloadUntil<T>(page: Page, read: () => Promise<T>, expected: T) {
  await expect
    .poll(
      async () => {
        await page.reload();
        return read();
      },
      { timeout: 30_000 },
    )
    .toEqual(expected);
}

const match = (scope: Page, home: string): Locator => matches(scope).filter({ hasText: home });

test('a league goes public, a result reaches visitors, and unpublishing takes it all offline', async ({
  page: admin,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('pj', 'journey');
  const { api } = owner;
  // The league itself is built through the API: league.spec.ts and the workspace
  // specs already drive those screens.
  const teams = [];
  for (const name of NAMES) {
    teams.push(await api.teams.create(org.id, { name, sport: 'football', gender: 'MEN' }));
  }
  const competition = await api.competitions.create(org.id, {
    name: 'Premier League',
    sport: 'football',
  });
  const season = await api.competitions.createSeason(org.id, competition.id, {
    name: 'This season',
    startsOn: dayFromNow(org, -30),
    endsOn: dayFromNow(org, 100),
  });
  const division = await api.competitions.createDivision(org.id, season.id, {
    name: 'Division One',
  });
  await api.competitions.setEntries(
    org.id,
    division.id,
    teams.map((t) => t.id),
  );
  // The first round was played yesterday; two more are to come.
  await api.fixtures.generate(org.id, division.id, {
    doubleRound: false,
    firstRoundDate: dayFromNow(org, -1),
    daysBetweenRounds: 7,
    kickoffTime: '15:00',
    useHomeVenues: false,
  });
  const { items } = await api.fixtures.list(org.id, division.id, { limit: 100 });
  const first = items.find((f) => f.round === 1)!;
  const [home, away] = [first.home.name, first.away.name];

  const site = `/en/orgs/${org.id}/site`;
  const publishButton = admin.getByRole('button', { name: 'Publish website' });
  await login(admin, owner.email);
  await admin.goto(site);
  await publishButton.click();
  await expect(admin.getByText('Your website is published.')).toBeVisible();

  // A visitor: another browser context, with no session.
  const visitor = await browser.newContext();
  try {
    const fixtures = await visitor.newPage();
    await fixtures.goto(siteAddress(org.slug, '/fixtures?view=all'));
    await expect(matches(fixtures)).toHaveCount(6);
    await expect(match(fixtures, home).first()).toContainText(away);

    const table = await visitor.newPage();
    await table.goto(siteAddress(org.slug, '/tables'));
    const results = await visitor.newPage();
    await results.goto(siteAddress(org.slug, '/results'));
    await expect(matches(results)).toHaveCount(0);
    const tableWidget = await visitor.newPage();
    await tableWidget.goto(siteAddress(org.slug, '/embed/table'));
    const resultsWidget = await visitor.newPage();
    await resultsWidget.goto(siteAddress(org.slug, '/embed/results'));
    await expect(resultsWidget.locator('main li')).toHaveCount(0);

    await admin.goto(`/en/orgs/${org.id}/fixtures/${first.id}`);
    const form = admin.getByRole('form', { name: 'Result' });
    for (const [team, score] of [
      [home, '3'],
      [away, '1'],
    ] as const) {
      await form.getByRole('group', { name: team }).getByLabel('Score').fill(score);
    }
    await form.getByRole('button', { name: 'Save result' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

    // The winner on top; the two yet to play stay above the loser, by name.
    const rest = NAMES.filter((name) => name !== home && name !== away).sort();
    const expected = [`${home}:3`, ...rest.map((name) => `${name}:0`), `${away}:0`];
    await reloadUntil(table, points(table), expected);
    await reloadUntil(tableWidget, points(tableWidget), expected);
    const score = [new RegExp(`${home}\\s*3`), new RegExp(`${away}\\s*1`)];
    for (const [list, one] of [
      [results, matches(results)],
      [resultsWidget, resultsWidget.locator('main li')],
    ] as const) {
      await reloadUntil(list, () => one.count(), 1);
      for (const line of score) await expect(one).toContainText(line);
    }

    // Everywhere a visitor, or another program, gets the league from.
    const statusOf = {
      site: async () => (await rawRequest(siteHost(org.slug), '/')).status,
      widget: async () => (await rawRequest(siteHost(org.slug), '/embed/table')).status,
      calendar: async () => (await rawRequest(siteHost(org.slug), '/calendar.ics')).status,
      api: async () => (await fetch(`${API_URL}/v1/public/sites/${org.slug}`)).status,
    };
    const statuses = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(statusOf).map(async ([name, read]) => [name, await read()] as const),
        ),
      );
    const all = (status: number) => ({
      site: status,
      widget: status,
      calendar: status,
      api: status,
    });
    // All are there, and remembered, when the site is taken down.
    expect(await statuses()).toEqual(all(200));

    await admin.goto(site);
    await admin.getByRole('link', { name: 'Unpublish website' }).click();
    await admin.getByRole('button', { name: 'Yes, unpublish' }).click();
    await expect(admin.getByText('Your website is not published.')).toBeVisible();
    await expect.poll(statuses, { timeout: GONE_WITHIN_MS }).toEqual(all(404));
    await fixtures.reload();
    await expect(fixtures.locator('body')).not.toContainText(home);
    await tableWidget.reload();
    await expect(tableWidget.locator('body')).toHaveText('This widget is not available.');

    await publishButton.click();
    await expect(admin.getByText('Your website is published.')).toBeVisible();
    await expect.poll(statuses, { timeout: GONE_WITHIN_MS }).toEqual(all(200));
    await reloadUntil(table, points(table), expected);
  } finally {
    await visitor.close();
  }
});
