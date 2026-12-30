import { expect, test, type Page } from '@playwright/test';
import { clock, leagueWithOwner, scoreOnPhone, siteAddress } from './helpers';
import {
  dayFromNow,
  expectNoSidewaysScroll,
  get,
  league,
  picture,
  publish,
  section,
  withoutScripts,
} from './site-helpers';

const matches = (page: Page) => page.getByRole('main').locator('li:has(> div > time)');
const filter = (page: Page, name: string) => page.getByRole('navigation', { name, exact: true });

test('fixtures and results can be filtered by division, and paged, without JavaScript', async ({
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('pm', 'lists');
  const first = await league(owner, org, ['Dynamos', 'Highlanders'], 'Premier League');
  const second = await league(owner, org, ['Harare Queens', 'Mutare Stars'], 'Cup');
  for (let i = 1; i <= 21; i++) await first.match(0, 1, i);
  await second.match(0, 1, 2, '18:30');
  for (let i = 1; i <= 21; i++) await first.played(0, 1, -i, [i, 0]);
  await second.played(0, 1, -2, [50, 0]);
  await publish(owner, org);

  await withoutScripts(browser, async (page) => {
    await page.goto(siteAddress(org.slug, '/fixtures'));
    await expect(matches(page)).toHaveCount(20);
    await expect(page.getByRole('link', { name: 'Fixtures', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const divisions = filter(page, 'Division');
    await expect(divisions.getByRole('link')).toHaveText([
      'All divisions',
      'Cup · Division One',
      'Premier League · Division One',
    ]);
    await expect(divisions.locator('[aria-current]')).toHaveText('All divisions');
    await picture(page, 'fixtures');

    await divisions.getByRole('link', { name: 'Premier League' }).click();
    await expect(divisions.locator('[aria-current]')).toHaveText('Premier League · Division One');
    await expect(matches(page)).toHaveCount(20);
    await expect(page.getByRole('main')).not.toContainText('Harare Queens');
    // The next page keeps the filter.
    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(matches(page)).toHaveCount(1);
    await expect(divisions.locator('[aria-current]')).toHaveText('Premier League · Division One');
    await expect(page.getByRole('link', { name: 'Next page' })).toHaveCount(0);
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
      'href',
      siteAddress(org.slug, '/fixtures'),
    );
    await page.getByRole('link', { name: 'Back to the first page' }).click();
    await expect(page).toHaveURL(/\/fixtures\?divisionId=[^&]+$/);

    await page.goto(siteAddress(org.slug, '/results'));
    await expect(matches(page)).toHaveCount(20);
    await expect(matches(page).nth(0)).toContainText(/Dynamos\s*1\s*H/);
    await picture(page, 'results');
    await filter(page, 'Division').getByRole('link', { name: 'Cup' }).click();
    await expect(matches(page)).toHaveCount(1);
    await expect(matches(page)).toContainText(/Harare Queens\s*50/);
    await matches(page).getByRole('link', { name: 'Match details Harare Queens v' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Harare Queens v Mutare Stars',
    );
  });

  // One team's matches, as the team page links to them.
  const team = first.teams[0]!;
  const own = await get(org, `/fixtures?teamId=${team.id}`);
  expect(own.body).toContain('All teams');
  expect(own.body).not.toContain('Mutare Stars');

  // Whatever is in the address, the page shows: what names nothing is no filter.
  for (const query of [
    'divisionId=nope',
    'divisionId=%00%22&teamId=%F0%9F%8F%89',
    'teamId=nope',
    'divisionId[]=x&view=x',
    'cursor=nope',
    'cursor=%00',
    'cursor=a&cursor=b',
    `cursor=${'x'.repeat(3000)}`,
  ]) {
    for (const path of ['/fixtures', '/results']) {
      const res = await get(org, `${path}?${query}`);
      expect(res.status, `${path}?${query}`).toBe(200);
      expect(res.body, `${path}?${query}`).toContain('Mutare Stars');
      expect(res.body).toMatch(/aria-current="true"[^>]*>All divisions/);
    }
  }
});

test('postponed and cancelled are obvious in lists', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pm', 'status');
  const names = ['One', 'Two', 'Three', 'Four'];
  const { teams, match } = await league(owner, org, names, 'Cup');
  const status = async (id: string, to: 'POSTPONED' | 'CANCELLED' | 'ABANDONED') =>
    owner.api.fixtures.update(org.id, id, { status: to });
  await status((await match(0, 1, 1)).id, 'POSTPONED');
  const cancelled = await match(1, 2, 2);
  await status(cancelled.id, 'CANCELLED');
  await status((await match(2, 3, -1)).id, 'ABANDONED');
  // Called off today, after its kickoff time.
  await status((await match(1, 2, 0, '00:00')).id, 'CANCELLED');
  const live = await match(0, 3, 0, '00:00');
  const player = await owner.api.players.create(org.id, {
    firstName: 'Private',
    lastName: 'Person',
    gender: 'MALE',
  });
  await owner.api.fixtures.addEvent(org.id, live.id, {
    type: 'yellowCard',
    teamId: teams[0]!.id,
    playerId: player.id,
    clockMs: 0,
  });
  await publish(owner, org);

  await page.goto(siteAddress(org.slug, '/fixtures'));
  await expect(matches(page)).toHaveCount(4);
  await expect(matches(page).filter({ hasText: 'Live' })).toHaveCount(1);
  await expect(matches(page).filter({ hasText: 'Cancelled' })).toHaveCount(2);
  await expect(matches(page).nth(2)).toContainText('Postponed');
  await expect(matches(page).nth(3)).toContainText('Cancelled');
  await expect(page.getByRole('main')).not.toContainText(/Abandoned|Awaiting/);
  await picture(page, 'fixtures-called-off');
  await filter(page, 'Show').getByRole('link', { name: 'All matches' }).click();
  await expect(matches(page)).toHaveCount(5);
  await expect(matches(page).nth(0)).toContainText('Abandoned');
  await expect(matches(page).nth(4)).toContainText('Cancelled');
  await expect(page.getByRole('main')).not.toContainText('Awaiting');
  await picture(page, 'fixtures-status');

  // The home page and the team's own page show it too.
  for (const path of ['/', `/teams/${teams[2]!.id}`]) {
    await page.goto(siteAddress(org.slug, path));
    const next = section(page, 'Next matches').getByRole('listitem');
    await expect(next.filter({ hasText: 'Cancelled' }), path).toHaveCount(2);
    await expect(page.getByRole('main'), path).not.toContainText('Awaiting');
  }
  await picture(page, 'team-called-off');

  await page.goto(siteAddress(org.slug, `/matches/${cancelled.id}`));
  await expect(page.getByRole('main')).toContainText('Cancelled');
  await page.goto(siteAddress(org.slug, `/matches/${live.id}`));
  await expect(page.getByRole('main')).toContainText('Live');
  // The event shows with its team; that a name is held back does not.
  await expect(section(page, 'Timeline').getByRole('listitem')).toHaveText("1'Yellow CardOne");
  expect(await page.content()).not.toContain('Private');
});

test('a match page shows score, venue with a map link, lineups, timeline and past meetings, and leaves out what it lacks', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('pm', 'match');
  const { api } = owner;
  const { teams, match, played } = await league(
    owner,
    org,
    ['Dynamos FC', 'Highlanders FC'],
    'Premier League',
  );
  await played(1, 0, -30, [1, 1]);
  const venue = await api.venues.create(org.id, {
    name: 'Rufaro & Sons',
    address: 'Mbare, Harare',
    latitude: -17.853,
    longitude: 31.036,
  });
  const fixture = await match(0, 1, -2);
  await api.fixtures.update(org.id, fixture.id, { venueId: venue.id });
  const people = [];
  for (const [firstName, dateOfBirth] of [
    ['Tendai', '1998-05-01'],
    ['Farai', '1999-05-01'],
    ['Child', '2015-05-01'],
  ] as const) {
    people.push(
      await api.players.create(org.id, {
        firstName,
        lastName: 'Moyo',
        dateOfBirth,
        gender: 'MALE',
      }),
    );
  }
  const [striker, sub, child] = people.map((p) => p.id) as [string, string, string];
  await api.fixtures.setLineup(org.id, fixture.id, teams[0]!.id, [
    { playerId: striker, starter: true, shirtNumber: 9, position: 'FWD' },
    { playerId: child, starter: true, shirtNumber: 10, position: 'MID' },
    { playerId: sub, starter: false, shirtNumber: 14 },
  ]);
  const event = (type: string, minute: number, playerId: string, secondaryPlayerId?: string) =>
    api.fixtures.addEvent(org.id, fixture.id, {
      type,
      teamId: teams[0]!.id,
      playerId,
      secondaryPlayerId,
      clockMs: minute * 60_000 - 1,
    });
  await event('goal', 12, striker, child);
  await event('goal', 30, child);
  await event('substitution', 60, striker, sub);
  await api.fixtures.setResult(org.id, fixture.id, { home: { score: 2 }, away: { score: 0 } });
  await api.site.update(org.id, { published: true, showPlayers: true });

  const res = await page.goto(siteAddress(org.slug, `/matches/${fixture.id}`));
  expect(res?.status()).toBe(200);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Dynamos FC v Highlanders FC');
  await expect(main).toContainText('2 – 0');
  await expect(main.getByText('Dynamos FC 2, Highlanders FC 0', { exact: true })).toBeAttached();
  await expect(main).toContainText(
    /(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]+ \d{4} · 15:00/,
  );
  await expect(main).toContainText('Rufaro & Sons');
  const map = main.getByRole('link', { name: 'Show on a map' });
  await expect(map).toHaveAttribute(
    'href',
    'https://www.google.com/maps/search/?api=1&query=-17.853%2C31.036',
  );
  await expect(map).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(main.getByRole('link', { name: 'Dynamos FC', exact: true })).toHaveAttribute(
    'href',
    `/teams/${teams[0]!.id}`,
  );

  await expect(section(page, 'Timeline').getByRole('listitem')).toHaveText([
    "12'Goal · Tendai MoyoDynamos FC",
    "30'GoalDynamos FC",
    "60'Substitution · on: Farai Moyo, off: Tendai MoyoDynamos FC",
  ]);
  const lineups = section(page, 'Lineups');
  await expect(lineups.getByRole('listitem')).toHaveText([
    'Number 9Tendai MoyoForward',
    'Number 10PlayerMidfielder',
    'Number 14Farai Moyo',
  ]);
  await expect(lineups).toContainText('Highlanders FCNo lineup has been entered.');
  await expect(section(page, 'Past meetings').getByRole('listitem')).toHaveCount(1);
  expect(await page.content()).not.toContain('Child');

  const data = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent()) ?? '',
  ) as object;
  expect(data).toMatchObject({
    '@type': 'SportsEvent',
    name: 'Dynamos FC v Highlanders FC',
    url: siteAddress(org.slug, `/matches/${fixture.id}`),
    location: { name: 'Rufaro & Sons', address: 'Mbare, Harare' },
  });
  expect(JSON.stringify(data)).not.toContain('Moyo');
  await picture(page, 'match');

  // A match with nothing but its teams and time.
  const bare = await match(0, 1, 5);
  await page.goto(siteAddress(org.slug, `/matches/${bare.id}`));
  await expect(main).toContainText('15:00');
  await expect(main.getByRole('heading')).toHaveText([
    'Dynamos FC v Highlanders FC',
    'Past meetings',
  ]);
  await expect(main).not.toContainText(/Venue|map|Awaiting/);
  await picture(page, 'match-bare');
});

test('a live match shows its score and "Live, 2nd half" on the site, match page and scoreboard', async ({
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('pm', 'live');
  const { division, teams, match, tableReady } = await league(
    owner,
    org,
    ['Dynamos', 'CAPS'],
    'Cup',
  );
  const { id } = await match(0, 1, 0, '00:00');
  const player = await owner.api.players.create(org.id, {
    firstName: 'Private',
    lastName: 'Person',
    gender: 'MALE',
  });
  const goal = (team: number) => ({
    kind: 'event' as const,
    type: 'goal',
    teamId: teams[team]!.id,
    playerId: player.id,
    period: 1,
    clockMs: 60_000,
  });
  await scoreOnPhone(owner, org, id, 'phone-1', [
    clock(1),
    goal(0),
    goal(0),
    goal(1),
    clock(1, 45, true),
  ]);
  await publish(owner, org);
  const pages = ['/', '/fixtures', `/teams/${teams[0]!.id}`, `/matches/${id}`, '/embed/scoreboard'];

  await withoutScripts(browser, async (page) => {
    const main = page.getByRole('main');
    const shows = async (status: string) => {
      for (const path of pages) {
        await page.goto(siteAddress(org.slug, path));
        await expect(main.getByText(status, { exact: true }), path).toBeVisible();
        // Each team with its own score, for a screen reader too.
        if (path.startsWith('/matches')) {
          await expect(main.getByText('Dynamos 2, CAPS 1', { exact: true })).toBeAttached();
          await expect(main.getByText('2 – 1', { exact: true })).toHaveAttribute(
            'aria-hidden',
            'true',
          );
        } else await expect(matches(page), path).toContainText(/Dynamos\s*2\s*C\s*CAPS\s*1/);
        // Neither the minute nor the person who keeps it.
        await expect(page.locator('body'), path).not.toContainText(/4[5-9](\+\d+)?'|Completed/);
        expect(await page.content(), path).not.toMatch(/live-owner|phone-1|Private/);
        await expectNoSidewaysScroll(page);
        await picture(page, `live${path.replace(/\W+/g, '-').slice(0, 9)}`);
      }
    };
    await shows('Live, 1st half ended');
    await scoreOnPhone(owner, org, id, 'phone-1', [clock(2, 2)]);
    // The site keeps its answers for a second.
    for (const path of pages) {
      await expect
        .poll(async () => (await get(org, path)).body, { message: path })
        .toContain('Live, 2nd half');
    }
    await shows('Live, 2nd half');
    await expect(page.getByRole('heading', { name: 'Live now' })).toBeVisible();

    // It is not a result: not in the results, nor in the table, nor in the data for search engines.
    await page.goto(siteAddress(org.slug, '/results'));
    await expect(main).toContainText('There are no results yet.');
    await page.goto(siteAddress(org.slug, `/matches/${id}`));
    const data = await page.locator('script[type="application/ld+json"]').textContent();
    expect(data).not.toMatch(/score|2nd half/i);
    await tableReady();
    const { tables } = await owner.api.standings.get(org.id, division.id);
    expect(tables?.overall.map((row) => row.values.P)).toEqual([0, 0]);
  });
});

test('a match with no result after kickoff says the result is awaited', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pm', 'await');
  const { match } = await league(owner, org, ['One', 'Two'], 'Cup');
  const { id } = await match(0, 1, -1);
  await publish(owner, org);
  await page.goto(siteAddress(org.slug, `/matches/${id}`));
  await expect(page.getByRole('main')).toContainText('Awaiting result');
  await page.goto(siteAddress(org.slug, '/fixtures?view=all'));
  await expect(matches(page)).toContainText('Awaiting result');
});

test("a rugby match shows the sport's own counts, and no football words", async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pm', 'rugby');
  const { api } = owner;
  const ids: string[] = [];
  for (const name of ['Old Hararians', 'Matabeleland']) {
    ids.push((await api.teams.create(org.id, { name, sport: 'rugby', gender: 'WOMEN' })).id);
  }
  const competition = await api.competitions.create(org.id, { name: 'Shield', sport: 'rugby' });
  const season = await api.competitions.createSeason(org.id, competition.id, {
    name: '2026',
    startsOn: dayFromNow(org, -10),
    endsOn: dayFromNow(org, 10),
  });
  const division = await api.competitions.createDivision(org.id, season.id, { name: 'Pool A' });
  await api.competitions.setEntries(org.id, division.id, ids);
  const fixture = await api.fixtures.create(org.id, division.id, {
    round: 1,
    homeTeamId: ids[0]!,
    awayTeamId: ids[1]!,
    kickoffDate: dayFromNow(org, -1),
    kickoffTime: '15:00',
  });
  await api.fixtures.setResult(org.id, fixture.id, {
    home: { score: 24, tries: 3 },
    away: { score: 10, tries: 1 },
  });
  await publish(owner, org);
  await page.goto(siteAddress(org.slug, `/matches/${fixture.id}`));
  await expect(page.getByRole('main')).toContainText('24 – 10');
  await expect(page.getByRole('main')).toContainText('Tries3 – 1');
  await expect(page.getByRole('main')).not.toContainText(/goal/i);
});

test('an unknown team, match or post is a 404 that can be read without JavaScript', async ({
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('pm', 'gone');
  const { owner: otherOwner, org: other } = await leagueWithOwner('pm', 'foreign');
  const theirs = await league(otherOwner, other, ['Theirs', 'Others'], 'Cup');
  const foreign = await theirs.match(0, 1, 1);
  await Promise.all([publish(owner, org), publish(otherOwner, other)]);
  const draft = await owner.api.news.create(org.id, { title: 'A draft', body: 'Secret' });

  await withoutScripts(browser, async (page) => {
    for (const path of [
      '/teams/nope',
      `/teams/${theirs.teams[0]!.id}`,
      '/matches/nope',
      `/matches/${foreign.id}`,
      '/news/nope',
      `/news/${draft.slug}`,
      '/matches',
      '/fixtures/x',
      '/teams/a/b',
      '/tables/x',
    ]) {
      const res = await page.goto(siteAddress(org.slug, path));
      expect(res?.status(), path).toBe(404);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
      await expect(page).toHaveTitle(`Page not found | ${org.name}`);
      await expect(page.locator('[aria-current]')).toHaveCount(0);
    }
  });
});

test('a team named </script><script>alert(1)</script> is shown as text and runs nothing', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('pm', 'script');
  const name = '</script><script>alert(1)</script>';
  const { teams, match, played, tableReady } = await league(owner, org, [name, 'Two'], name);
  const { id } = await match(0, 1, 2);
  await played(0, 1, -2, [1, 0]);
  const post = await owner.api.news.create(org.id, { title: name, body: name });
  await owner.api.news.update(org.id, post.id, { published: true });
  await publish(owner, org);
  await tableReady();

  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  for (const path of [
    '/',
    '/fixtures',
    '/results',
    '/tables',
    '/teams',
    `/teams/${teams[0]!.id}`,
    `/matches/${id}`,
    `/news/${post.slug}`,
  ]) {
    await page.goto(siteAddress(org.slug, path));
    await expect(page.getByRole('main'), path).toContainText(name);
    await page.setViewportSize({ width: 360, height: 800 });
    await expectNoSidewaysScroll(page);
  }
  expect(dialogs).toEqual([]);
});
