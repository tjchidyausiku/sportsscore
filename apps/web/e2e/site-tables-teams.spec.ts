import { expect, test, type Page } from '@playwright/test';
import { leagueWithOwner, siteAddress } from './helpers';
import {
  expectNoSidewaysScroll,
  get,
  league,
  picture,
  PNG,
  publish,
  section,
  withoutScripts,
} from './site-helpers';

const filter = (page: Page, name: string) => page.getByRole('navigation', { name, exact: true });

test('tables switch between competitions, seasons and home or away', async ({ page, browser }) => {
  const { owner, org } = await leagueWithOwner('pt', 'tables');
  const { api } = owner;
  const names = ['Dynamos FC', 'Highlanders FC', 'CAPS United'];
  const premier = await league(owner, org, names, 'Premier League');
  const { teams, division, played } = premier;
  await played(0, 1, -3, [3, 1]);
  await played(1, 2, -2, [2, 0]);
  await played(2, 0, -1, [1, 1]);
  const adjust = (team: number, column: string, delta: number) =>
    api.standings.addAdjustment(org.id, division.id, {
      teamId: teams[team]!.id,
      column,
      delta,
      reason: 'Private reason',
    });
  await adjust(0, 'PTS', -3);
  await adjust(1, 'PTS', 3);
  await adjust(2, 'F', -1);
  // A season that is over, whose division has no table yet.
  const old = await api.competitions.createSeason(org.id, premier.competition.id, {
    name: 'Last season',
    startsOn: '2024-02-01',
    endsOn: '2024-11-30',
  });
  await api.competitions.createDivision(org.id, old.id, { name: 'Division One' });
  // A competition with nothing but a season that is over.
  const cup = await api.competitions.create(org.id, { name: 'Cup', sport: 'football' });
  const ended = await api.competitions.createSeason(org.id, cup.id, {
    name: '2023',
    startsOn: '2023-02-01',
    endsOn: '2023-11-30',
  });
  await api.competitions.createDivision(org.id, ended.id, { name: 'Finals' });
  await publish(owner, org);
  await premier.tableReady();

  await page.goto(siteAddress(org.slug, `/tables?divisionId=${division.id}`));
  const table = page.getByRole('table', {
    name: 'Premier League, This season, Division One: Overall',
  });
  for (const name of ['Pos', 'Team', 'Played', 'Goals for', 'Goal difference', 'Points']) {
    await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible();
  }
  const row = (name: string) => table.getByRole('row').filter({ hasText: name });
  await expect(row('Dynamos FC')).toContainText('3 points deducted');
  await expect(row('Highlanders FC')).toContainText('3 points added');
  await expect(row('CAPS United')).toContainText('−1 Goals for');
  await expect(row('CAPS United').getByRole('link')).toHaveAttribute(
    'href',
    `/teams/${teams[2]!.id}`,
  );
  await expect(page.locator('body')).not.toContainText('Private reason');
  await expect(filter(page, 'Season').getByRole('link')).toHaveText(['This season', 'Last season']);
  await picture(page, 'tables');

  // On a phone only the table's own box scrolls.
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoSidewaysScroll(page);
  // The points stay in sight all the same.
  const points = await table.getByRole('columnheader', { name: 'Points' }).boundingBox();
  expect(points!.x + points!.width).toBeLessThanOrEqual(360);

  await withoutScripts(browser, async (plain) => {
    await plain.goto(siteAddress(org.slug, `/tables?divisionId=${division.id}`));
    await filter(plain, 'Matches counted').getByRole('link', { name: 'Home' }).click();
    await expect(
      plain.getByRole('table', { name: 'Premier League, This season, Division One: Home' }),
    ).toBeVisible();
    await expect(plain.getByText('deducted')).toHaveCount(0);
    await filter(plain, 'Season').getByRole('link', { name: 'Last season' }).click();
    const main = plain.getByRole('main');
    await expect(main).toContainText('Last season · Ended Sat 30 Nov 2024');
    await expect(main).toContainText(/has not been calculated yet|No teams are entered/);
    // The view stays chosen.
    await expect(filter(plain, 'Matches counted').locator('[aria-current]')).toHaveText('Home');
    await filter(plain, 'Competition').getByRole('link', { name: 'Cup' }).click();
    await expect(main).toContainText('Cup · Finals');
    await expect(main).toContainText('2023 · Ended Thu 30 Nov 2023');
    await picture(plain, 'tables-ended');
    await expect(plain.locator('link[rel=canonical]')).toHaveAttribute(
      'href',
      siteAddress(org.slug, '/tables'),
    );
  });
  // What names nothing gives the first table, and the page says which it is.
  for (const query of ['divisionId=nope', 'divisionId=%00&view=x', 'divisionId[]=1']) {
    const res = await get(org, `/tables?${query}`);
    expect([query, res.status]).toEqual([query, 200]);
    expect(res.body).toContain('Cup · Finals');
  }
});

test('a team page shows its squad only when names are on', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pt', 'squad');
  const { api } = owner;
  const { teams, season, match, played } = await league(
    owner,
    org,
    ['Dynamos FC', 'Highlanders FC'],
    'Premier League',
  );
  const home = teams[0]!;
  const venue = await api.venues.create(org.id, { name: 'Rufaro', address: 'Mbare' });
  await api.teams.update(org.id, home.id, { homeVenueId: venue.id });
  await match(0, 1, 3);
  await played(1, 0, -3, [0, 2]);
  const members = [];
  for (const [firstName, dateOfBirth, shirtNumber, position] of [
    ['Tendai', '1998-05-01', 9, 'FWD'],
    ['Child', '2015-05-01', 10, 'MID'],
    ['Farai', '1999-05-01', null, null],
  ] as const) {
    const { id } = await api.players.create(org.id, {
      firstName,
      lastName: 'Moyo',
      dateOfBirth,
      gender: 'MALE',
    });
    members.push({ playerId: id, shirtNumber, position });
  }
  await api.competitions.setSquad(org.id, season.id, home.id, members);
  await publish(owner, org);

  const address = siteAddress(org.slug, `/teams/${home.id}`);
  await page.goto(address);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Dynamos FC');
  await expect(main).toContainText('Football · Men');
  await expect(main).toContainText('Home venue: Rufaro, Mbare');
  await expect(section(page, 'Next matches').getByRole('listitem')).toHaveCount(1);
  await expect(section(page, 'Latest results').getByRole('listitem')).toHaveCount(1);
  await expect(section(page, 'Competitions').getByRole('link')).toHaveText(
    'Premier League · Division One',
  );
  await expect(page.getByRole('link', { name: 'Teams', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(section(page, 'Squad')).toHaveCount(0);
  expect(await page.content()).not.toContain('Moyo');

  await api.site.update(org.id, { showPlayers: true });
  await page.waitForTimeout(1_100);
  await page.goto(address);
  await expect(section(page, 'Squad').getByRole('listitem')).toHaveText([
    'Number 9Tendai MoyoForward',
    'Farai Moyo',
  ]);
  expect(await page.content()).not.toContain('Child');
  await picture(page, 'team');
});

test('offers a calendar link', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pt', 'calendar');
  const { teams, division, match } = await league(owner, org, ['One', 'Two', 'Three'], 'Cup');
  await match(0, 1, 3);
  await match(1, 2, 4);
  await publish(owner, org);
  const team = teams[0]!.id;
  const feed = siteAddress(org.slug, `/calendar.ics?teamId=${team}`);
  await page.goto(siteAddress(org.slug, `/teams/${team}`));
  const calendar = section(page, 'Calendar');
  await expect(calendar.getByRole('link', { name: 'Subscribe' })).toHaveAttribute(
    'href',
    feed.replace('http:', 'webcal:'),
  );
  await expect(calendar.getByRole('link', { name: 'Calendar link' })).toHaveAttribute('href', feed);

  const events = (body: string) => body.match(/BEGIN:VEVENT/g)?.length ?? 0;
  const own = await get(org, `/calendar.ics?teamId=${team}&limit=x&other=1`);
  expect(own.status).toBe(200);
  expect(own.headers['content-type']).toBe('text/calendar; charset=utf-8');
  expect(own.headers['cache-control']).toBe('public, max-age=1');
  expect(own.body).toMatch(/^BEGIN:VCALENDAR\r\n/);
  expect(events(own.body)).toBe(1);
  for (const path of ['/calendar.ics', `/calendar.ics?divisionId=${division.id}`]) {
    expect(events((await get(org, path)).body), path).toBe(2);
  }
  for (const query of ['teamId=nope', 'divisionId=nope', 'teamId=', `teamId=${team}&teamId=x`]) {
    const res = await get(org, `/calendar.ics?${query}`);
    expect([query, res.status, res.body]).toEqual([query, 404, '']);
    expect(res.headers['cache-control']).toBe('no-store');
  }
});

test('teams of one name can be told apart', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pt', 'teams');
  const { api } = owner;
  const { division, teams } = await league(owner, org, ['Dynamos', 'Highlanders'], 'Cup');
  const youth = await api.teams.create(org.id, {
    name: 'Dynamos',
    sport: 'football',
    gender: 'MEN',
    ageGroup: 'U17',
  });
  await api.teams.setLogo(org.id, youth.id, PNG, 'image/png');
  // Not entered anywhere, so not public.
  await api.teams.create(org.id, { name: 'Unentered', sport: 'football', gender: 'MEN' });
  await api.competitions.setEntries(
    org.id,
    division.id,
    [...teams, youth].map((t) => t.id),
  );
  await publish(owner, org);
  await page.goto(siteAddress(org.slug, '/teams'));
  const items = page.getByRole('main').getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.filter({ hasText: 'Football · Men · U17' })).toHaveCount(1);
  await expect(page.getByRole('main')).not.toContainText('Unentered');
  await picture(page, 'teams');
  await items.filter({ hasText: 'U17' }).getByRole('link').click();
  await expect(page).toHaveTitle(`Dynamos (Men · U17) | ${org.name}`);
  await expect(page.getByRole('main')).toContainText('There are no matches yet.');
});
