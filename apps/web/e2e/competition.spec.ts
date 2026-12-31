import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ApiClient, DivisionView, PlayerView, SeasonView, TeamView } from '@ss/sdk';
import {
  inviteAndReadLink,
  leagueWithOwner as makeLeague,
  login,
  registerViaApi as makeUser,
} from './helpers';

const leagueWithOwner = (tag: string) => makeLeague('cp', tag);

const nav = (page: Page) => page.getByRole('navigation', { name: 'Organisation' });
const form = (scope: Page | Locator, name: string) => scope.getByRole('form', { name });
const round = (page: Page, n: number) =>
  page.getByRole('list', { name: `Round ${n}`, exact: true });

const TEAM_NAMES = ['Dynamos FC', 'Highlanders FC', 'CAPS United', 'Ngezi Platinum'];

/** Teams of one sport, created in small parallel batches. */
async function createTeams(
  api: ApiClient,
  orgId: string,
  names: string[],
  sport = 'football',
): Promise<TeamView[]> {
  const teams: TeamView[] = [];
  for (let i = 0; i < names.length; i += 12) {
    teams.push(
      ...(await Promise.all(
        names
          .slice(i, i + 12)
          .map((name) => api.teams.create(orgId, { name, sport, gender: 'MEN' })),
      )),
    );
  }
  return teams;
}

/** A football competition with a 2027 season and one division, built through the API. */
async function seasonWithDivision(
  api: ApiClient,
  orgId: string,
): Promise<{ competitionId: string; season: SeasonView; division: DivisionView }> {
  const competition = await api.competitions.create(orgId, {
    name: 'Premier League',
    sport: 'football',
  });
  const season = await api.competitions.createSeason(orgId, competition.id, {
    name: '2027',
    startsOn: '2027-03-01',
    endsOn: '2027-11-30',
  });
  const division = await api.competitions.createDivision(orgId, season.id, { name: 'Main' });
  return { competitionId: competition.id, season, division };
}

test('an admin runs a league: competition, season, division, entries, fixtures and a squad', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('journey');
  await createTeams(owner.api, org.id, TEAM_NAMES);
  await owner.api.players.create(org.id, { firstName: 'Tino', lastName: 'Moyo', gender: 'MALE' });
  await owner.api.players.create(org.id, {
    firstName: 'Rudo',
    lastName: 'Motsi',
    gender: 'FEMALE',
  });
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}`);

  // Competition.
  await nav(page).getByRole('link', { name: 'Competitions' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/competitions`);
  await page.getByRole('link', { name: 'New competition' }).click();
  const newCompetition = form(page, 'New competition');
  await newCompetition.getByLabel('Name', { exact: true }).fill('Harare Premier League');
  await expect(newCompetition.getByLabel('Sport').locator('option')).toContainText([
    'Football',
    'Rugby',
  ]);
  await newCompetition.getByLabel('Sport').selectOption('football');
  await newCompetition.getByRole('button', { name: 'Create competition' }).click();
  await expect(
    page.getByRole('heading', { name: 'Harare Premier League', level: 2 }),
  ).toBeVisible();

  // Season.
  const newSeason = form(page, 'New season');
  await newSeason.getByLabel('Name', { exact: true }).fill('2027');
  await newSeason.getByLabel('Starts on').fill('2027-03-01');
  await newSeason.getByLabel('Ends on').fill('2027-11-30');
  await newSeason.getByRole('button', { name: 'Create season' }).click();
  await expect(page.getByRole('heading', { name: '2027', level: 2 })).toBeVisible();
  await expect(page.getByText('2027-03-01')).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Competitions' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // Division.
  const newDivision = form(page, 'New division');
  await newDivision.getByLabel('Name', { exact: true }).fill('Main');
  await newDivision.getByRole('button', { name: 'Create division' }).click();
  await expect(page.getByRole('heading', { name: 'Main', level: 2 })).toBeVisible();

  await expect(nav(page).getByRole('link', { name: 'Competitions' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // Entries: only football teams are offered; all four are entered.
  const entries = form(page, 'Division teams');
  await expect(entries.getByRole('checkbox')).toHaveCount(4);
  for (const name of TEAM_NAMES) await entries.getByLabel(name).check();
  await entries.getByRole('button', { name: 'Save teams' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  for (const name of TEAM_NAMES) await expect(entries.getByLabel(name)).toBeChecked();

  // Fixtures: a double round on 2027-03-06 at 15:00, a week apart.
  const generate = form(page, 'Generate fixtures');
  await generate.getByLabel('Double round').check();
  await generate.getByLabel('First round date').fill('2027-03-06');
  await generate.getByLabel('Days between rounds').fill('7');
  await generate.getByLabel('Kickoff time').fill('15:00');
  await generate.getByRole('button', { name: 'Generate fixtures' }).click();
  await expect(page).toHaveURL(/\/divisions\/[^/]+\/fixtures$/);
  await expect(page.getByRole('heading', { name: /^Round \d+$/ })).toHaveText([
    'Round 1',
    'Round 2',
    'Round 3',
    'Round 4',
    'Round 5',
    'Round 6',
  ]);
  for (let n = 1; n <= 6; n++) await expect(round(page, n).getByRole('listitem')).toHaveCount(2);
  await expect(round(page, 1).getByRole('listitem').first()).toContainText('Mar 6, 2027, 15:00');
  await expect(round(page, 2).getByRole('listitem').first()).toContainText('Mar 13, 2027, 15:00');
  await expect(round(page, 1).getByRole('listitem').first()).toContainText('Scheduled');
  await expect(nav(page).getByRole('link', { name: 'Competitions' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // Back on the division page, generating is no longer offered; fixtures and standings are linked.
  await page.getByRole('link', { name: 'Main' }).click();
  await expect(form(page, 'Generate fixtures')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Fixtures' })).toHaveAttribute(
    'href',
    /\/divisions\/[^/]+\/fixtures$/,
  );
  await expect(page.getByRole('link', { name: 'Standings' })).toHaveAttribute(
    'href',
    /\/divisions\/[^/]+\/standings$/,
  );

  // Squad: search, add, set shirt number and position, save, reload.
  await page.getByRole('link', { name: '2027' }).click();
  await page
    .getByRole('list', { name: 'Squads' })
    .getByRole('link', { name: 'Dynamos FC' })
    .click();
  const squad = form(page, 'Squad');
  await page.getByRole('searchbox', { name: 'Search players' }).fill('moyo');
  await page.getByRole('button', { name: 'Search' }).click();
  await squad.getByRole('button', { name: 'Add Tino Moyo' }).click();
  await expect(squad.getByRole('button', { name: 'Add Tino Moyo' })).toHaveCount(0);
  const row = squad.getByRole('listitem').filter({ hasText: 'Tino Moyo' });
  await row.getByLabel('Shirt number').fill('1');
  await row.getByLabel('Position').selectOption('GK');
  await squad.getByRole('button', { name: 'Save squad' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await page.reload();
  const saved = page
    .getByRole('form', { name: 'Squad' })
    .getByRole('listitem')
    .filter({ hasText: 'Tino Moyo' });
  await expect(saved.getByLabel('Position')).toHaveValue('GK');
  await expect(saved.getByLabel('Position').locator('option:checked')).toHaveText('Goalkeeper');
  await expect(saved.getByLabel('Shirt number')).toHaveValue('1');
});

test('a long season lists every fixture, and a round on a page boundary is whole', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('paging');
  const teams = await createTeams(
    owner.api,
    org.id,
    Array.from({ length: 12 }, (_, i) => `Side ${String.fromCharCode(65 + i)}`),
  );
  const { division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(
    org.id,
    division.id,
    teams.map((t) => t.id),
  );
  const generated = await owner.api.fixtures.generate(org.id, division.id, {
    doubleRound: true,
    firstRoundDate: '2027-03-06',
    daysBetweenRounds: 7,
    kickoffTime: '15:00',
    useHomeVenues: false,
  });
  expect(generated).toHaveLength(132);
  // The API pages at 100, so round 17 (fixtures 97-102) is split across two pages.
  expect(
    (await owner.api.fixtures.list(org.id, division.id, { limit: 100 })).nextCursor,
  ).not.toBeNull();

  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}/fixtures`);
  await expect(page.getByRole('heading', { name: /^Round \d+$/ })).toHaveCount(22);
  await expect(page.getByRole('list', { name: /^Round \d+$/ }).getByRole('listitem')).toHaveCount(
    132,
  );
  await expect(round(page, 17).getByRole('listitem')).toHaveCount(6);
  await expect(round(page, 22).getByRole('listitem')).toHaveCount(6);
});

test('a completed fixture shows its status and score, and links to its page', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('score');
  const teams = await createTeams(owner.api, org.id, ['Alpha FC', 'Bravo FC']);
  const { division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(
    org.id,
    division.id,
    teams.map((t) => t.id),
  );
  const [fixture] = await owner.api.fixtures.generate(org.id, division.id, {
    doubleRound: false,
    firstRoundDate: '2027-03-06',
    daysBetweenRounds: 7,
    kickoffTime: '09:30',
    useHomeVenues: false,
  });
  await owner.api.fixtures.setResult(org.id, fixture!.id, {
    home: { score: 3 },
    away: { score: 1 },
  });
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}/fixtures`);
  const item = round(page, 1).getByRole('listitem');
  await expect(item).toContainText('Mar 6, 2027, 09:30');
  await expect(item).toContainText('Completed');
  await expect(item).toContainText('3 – 1');
  await expect(item.getByRole('link')).toHaveAttribute(
    'href',
    `/en/orgs/${org.id}/fixtures/${fixture!.id}`,
  );
});

test('generating with fewer than two teams shows the translated error and keeps the input', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('few');
  const [only] = await createTeams(owner.api, org.id, ['Lonely FC']);
  const { division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(org.id, division.id, [only!.id]);
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}`);
  const generate = form(page, 'Generate fixtures');
  await generate.getByLabel('First round date').fill('2027-04-03');
  await generate.getByLabel('Kickoff time').fill('14:00');
  await generate.getByLabel('Double round').check();
  await generate.getByRole('button', { name: 'Generate fixtures' }).click();
  await expect(generate.getByRole('alert')).toHaveText(
    'At least two teams are needed to create fixtures',
  );
  await expect(generate.getByLabel('First round date')).toHaveValue('2027-04-03');
  await expect(generate.getByLabel('Kickoff time')).toHaveValue('14:00');
  await expect(generate.getByLabel('Double round')).toBeChecked();
});

test('the entries editor keeps entered teams it would otherwise not show, and offers only the sport', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('entries');
  const [a, b, c, d] = await createTeams(owner.api, org.id, [
    'Ash FC',
    'Birch FC',
    'Cedar FC',
    'Dune FC',
  ]);
  await createTeams(owner.api, org.id, ['Rugby Rovers'], 'rugby');
  const { division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(org.id, division.id, [a!.id, b!.id, c!.id]);
  await owner.api.teams.archive(org.id, c!.id);

  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}`);
  const entries = form(page, 'Division teams');
  await expect(entries.getByLabel('Rugby Rovers')).toHaveCount(0);
  // The archived team is still entered: shown, checked and marked.
  await expect(entries.getByLabel('Cedar FC')).toBeChecked();
  await expect(entries.getByText('Archived')).toBeVisible();
  await entries.getByLabel('Dune FC').check();
  await entries.getByRole('button', { name: 'Save teams' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');

  const saved = (await owner.api.competitions.entries(org.id, division.id)).map((t) => t.id).sort();
  expect(saved).toEqual([a!.id, b!.id, c!.id, d!.id].sort());
});

test('a refused entries save keeps the ticks as they were posted', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('ticks');
  const [a, b, c] = await createTeams(owner.api, org.id, ['Ash FC', 'Birch FC', 'Cedar FC']);
  const { division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(org.id, division.id, [a!.id, b!.id]);
  await owner.api.fixtures.generate(org.id, division.id, {
    doubleRound: false,
    firstRoundDate: '2027-03-06',
    daysBetweenRounds: 7,
    kickoffTime: '15:00',
    useHomeVenues: false,
  });
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}`);
  const entries = form(page, 'Division teams');
  // A team that has fixtures can't leave the division.
  await entries.getByLabel('Birch FC').uncheck();
  await entries.getByLabel('Cedar FC').check();
  await entries.getByRole('button', { name: 'Save teams' }).click();
  await expect(entries.getByRole('alert')).toBeVisible();
  await expect(entries.getByLabel('Ash FC')).toBeChecked();
  await expect(entries.getByLabel('Birch FC')).not.toBeChecked();
  await expect(entries.getByLabel('Cedar FC')).toBeChecked();

  await entries.getByLabel('Birch FC').check();
  await entries.getByRole('button', { name: 'Save teams' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(entries.getByRole('alert')).toHaveCount(0);
  const stored = (await owner.api.competitions.entries(org.id, division.id)).map((t) => t.id);
  expect(stored.sort()).toEqual([a!.id, b!.id, c!.id].sort());
});

test('a refused competition keeps the chosen sport, and the retry stores it', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('sport');
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/competitions/new`);
  const create = form(page, 'New competition');
  await create.getByLabel('Sport').selectOption('rugby');
  await create.getByRole('button', { name: 'Create competition' }).click();
  await expect(create.getByRole('alert')).toBeVisible();
  await expect(create.getByLabel('Sport')).toHaveValue('rugby');
  await create.getByLabel('Name', { exact: true }).fill('Rugby Cup');
  await create.getByRole('button', { name: 'Create competition' }).click();
  await expect(page.getByRole('heading', { name: 'Rugby Cup', level: 2 })).toBeVisible();
  expect(await owner.api.competitions.list(org.id)).toMatchObject([
    { name: 'Rugby Cup', sport: 'rugby' },
  ]);
});

test('the squad editor keeps members it would otherwise not show, such as archived players', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('squad');
  const [team] = await createTeams(owner.api, org.id, ['Squad FC']);
  const { season } = await seasonWithDivision(owner.api, org.id);
  const mk = (lastName: string) =>
    owner.api.players.create(org.id, { firstName: 'Sam', lastName, gender: 'OTHER' });
  const [p1, p2, p3] = [await mk('Aaa'), await mk('Bbb'), await mk('Ccc')];
  await owner.api.competitions.setSquad(org.id, season.id, team!.id, [
    { playerId: p1.id, shirtNumber: 4, position: 'DEF' },
    { playerId: p2.id, shirtNumber: 5 },
  ]);
  await owner.api.players.archive(org.id, p2.id);

  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/seasons/${season.id}/teams/${team!.id}`);
  const squad = form(page, 'Squad');
  await expect(squad.getByRole('listitem')).toHaveCount(2);
  await expect(squad.getByRole('listitem').filter({ hasText: 'Sam Bbb' })).toBeVisible();

  const memberIds = async () =>
    (await owner.api.competitions.squad(org.id, season.id, team!.id)).members
      .map((m) => m.playerId)
      .sort();

  // Adding saves the rows as they are, so the archived member stays.
  await page.getByRole('searchbox', { name: 'Search players' }).fill('ccc');
  await page.getByRole('button', { name: 'Search' }).click();
  await squad.getByRole('button', { name: 'Add Sam Ccc' }).click();
  await expect(squad.getByLabel('Remove Sam Ccc')).toBeVisible();
  await expect.poll(memberIds).toEqual([p1.id, p2.id, p3.id].sort());
  const members = (await owner.api.competitions.squad(org.id, season.id, team!.id)).members;
  expect(members.find((m) => m.playerId === p1.id)).toMatchObject({
    shirtNumber: 4,
    position: 'DEF',
  });

  // Removing a member is explicit: tick it and save.
  await squad.getByLabel('Remove Sam Bbb').check();
  await squad.getByRole('button', { name: 'Save squad' }).click();
  await expect.poll(memberIds).toEqual([p1.id, p3.id].sort());
  await expect(squad.getByRole('listitem').filter({ hasText: 'Sam Bbb' })).toHaveCount(0);
});

test('searching for a player keeps the unsaved edits to the squad rows', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('draft');
  const [team] = await createTeams(owner.api, org.id, ['Draft FC']);
  const { season } = await seasonWithDivision(owner.api, org.id);
  const mk = (lastName: string) =>
    owner.api.players.create(org.id, { firstName: 'Dee', lastName, gender: 'OTHER' });
  const [p1, p2, p3] = [await mk('Aaa'), await mk('Bbb'), await mk('Ccc')];
  await owner.api.competitions.setSquad(org.id, season.id, team!.id, [
    { playerId: p1.id, shirtNumber: 4, position: 'DEF' },
    { playerId: p2.id, shirtNumber: 5 },
  ]);
  const members = async () =>
    (await owner.api.competitions.squad(org.id, season.id, team!.id)).members;

  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/seasons/${season.id}/teams/${team!.id}`);
  const squad = form(page, 'Squad');
  const first = squad.getByRole('listitem').filter({ hasText: 'Dee Aaa' });
  await first.getByLabel('Shirt number').fill('9');
  await first.getByLabel('Position').selectOption('GK');
  await squad.getByLabel('Remove Dee Bbb').check();

  // Enter in the search box searches; nothing is saved by it.
  await squad.getByRole('searchbox', { name: 'Search players' }).fill('ccc');
  await squad.getByRole('searchbox', { name: 'Search players' }).press('Enter');
  await expect(squad.getByRole('button', { name: 'Add Dee Ccc' })).toBeVisible();
  await expect(first.getByLabel('Shirt number')).toHaveValue('9');
  await expect(first.getByLabel('Position')).toHaveValue('GK');
  await expect(squad.getByLabel('Remove Dee Bbb')).toBeChecked();
  await expect(squad.getByLabel('Remove Dee Aaa')).not.toBeChecked();
  expect((await members()).map((m) => m.playerId).sort()).toEqual([p1.id, p2.id].sort());

  await squad.getByRole('button', { name: 'Add Dee Ccc' }).click();
  await expect(squad.getByLabel('Remove Dee Ccc')).toBeVisible();
  await expect
    .poll(async () => (await members()).map((m) => m.playerId).sort())
    .toEqual([p1.id, p3.id].sort());
  expect((await members()).find((m) => m.playerId === p1.id)).toMatchObject({
    shirtNumber: 9,
    position: 'GK',
  });
});

test('a full squad of 200 keeps its unsaved edits through a search and a failed save', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('big');
  const [team] = await createTeams(owner.api, org.id, ['Big FC']);
  const { season } = await seasonWithDivision(owner.api, org.id);
  const players: PlayerView[] = [];
  for (let i = 0; i < 200; i += 20) {
    players.push(
      ...(await Promise.all(
        Array.from({ length: 20 }, (_, j) =>
          owner.api.players.create(org.id, {
            firstName: 'Sq',
            lastName: `Mem${String(i + j).padStart(3, '0')}`,
            gender: 'OTHER',
          }),
        ),
      )),
    );
  }
  await owner.api.players.create(org.id, { firstName: 'Zzq', lastName: 'Target', gender: 'OTHER' });
  await owner.api.competitions.setSquad(
    org.id,
    season.id,
    team!.id,
    players.map((p, i) => ({ playerId: p.id, shirtNumber: i + 1, position: 'DEF' })),
  );
  const stored = async () =>
    (await owner.api.competitions.squad(org.id, season.id, team!.id)).members;

  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/seasons/${season.id}/teams/${team!.id}`);
  const squad = form(page, 'Squad');
  const row = (name: string) => squad.getByRole('listitem').filter({ hasText: name });
  await expect(squad.getByLabel('Position')).toHaveCount(200);
  await row('Sq Mem150').getByLabel('Shirt number').fill('77');
  await row('Sq Mem150').getByLabel('Position').selectOption('GK');
  await squad.getByLabel('Remove Sq Mem010').check();

  // A search carries the whole draft in the form, not the URL, and writes nothing.
  await squad.getByRole('searchbox', { name: 'Search players' }).fill('zzq');
  await squad.getByRole('searchbox', { name: 'Search players' }).press('Enter');
  await expect(squad.getByRole('button', { name: 'Add Zzq Target' })).toBeVisible();
  expect(page.url().length).toBeLessThan(300);
  await expect(squad.getByLabel('Position')).toHaveCount(200);
  await expect(row('Sq Mem150').getByLabel('Shirt number')).toHaveValue('77');
  await expect(row('Sq Mem150').getByLabel('Position')).toHaveValue('GK');
  await expect(squad.getByLabel('Remove Sq Mem010')).toBeChecked();
  expect(await stored()).toHaveLength(200);

  // A failed save keeps the draft too, removal tick included.
  await row('Sq Mem150').getByLabel('Shirt number').fill('1000');
  await squad.getByRole('button', { name: 'Save squad' }).click();
  await expect(squad.getByRole('alert')).toHaveText('Please check the form and try again.');
  await expect(row('Sq Mem150').getByLabel('Shirt number')).toHaveValue('1000');
  await expect(row('Sq Mem150').getByLabel('Position')).toHaveValue('GK');
  await expect(squad.getByLabel('Remove Sq Mem010')).toBeChecked();
  expect(await stored()).toHaveLength(200);

  await row('Sq Mem150').getByLabel('Shirt number').fill('78');
  await squad.getByRole('button', { name: 'Save squad' }).click();
  await expect.poll(async () => (await stored()).length).toBe(199);
  const edited = (await stored()).find((m) => m.playerId === players[150]!.id);
  expect(edited).toMatchObject({ shirtNumber: 78, position: 'GK' });
});

test('a team manager edits a squad but has no admin controls; a fan only reads it', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('manager');
  const [team, other] = await createTeams(owner.api, org.id, ['Managed FC', 'Other FC']);
  const { competitionId, season, division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(org.id, division.id, [team!.id]);
  const player = await owner.api.players.create(org.id, {
    firstName: 'Tino',
    lastName: 'Moyo',
    gender: 'MALE',
  });
  const base = `/en/orgs/${org.id}`;
  const squadUrl = `${base}/seasons/${season.id}/teams/${team!.id}`;
  const join = async (role: 'TEAM_MANAGER' | 'FAN') => {
    const member = await makeUser('cp', role.toLowerCase().replace('_', '-'));
    const teams = role === 'TEAM_MANAGER' ? [team!.id] : undefined;
    const link = await inviteAndReadLink(owner.api, org.id, member.email, role, teams);
    await page.context().clearCookies();
    await login(page, member.email);
    await page.goto(link);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/en\/dashboard$/);
  };

  await join('TEAM_MANAGER');
  await page.goto(squadUrl);
  const squad = form(page, 'Squad');
  await squad.getByRole('searchbox', { name: 'Search players' }).fill('moyo');
  await squad.getByRole('button', { name: 'Search' }).click();
  await squad.getByRole('button', { name: 'Add Tino Moyo' }).click();
  // The search is kept after an Add, and finds nobody else.
  await expect(squad.getByLabel('Remove Tino Moyo')).toBeVisible();
  await squad.getByLabel('Shirt number').fill('10');
  await squad.getByLabel('Position').selectOption('MID');
  await squad.getByRole('button', { name: 'Save squad' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect
    .poll(async () => (await owner.api.competitions.squad(org.id, season.id, team!.id)).members)
    .toMatchObject([{ playerId: player.id, shirtNumber: 10, position: 'MID' }]);

  // Any other team's squad is only shown: the manager is not linked to it.
  await page.goto(`${base}/seasons/${season.id}/teams/${other!.id}?q=moyo`);
  await expect(page.getByRole('heading', { name: 'Other FC squad' })).toBeVisible();
  await expect(form(page, 'Squad')).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search players' })).toHaveCount(0);

  await page.goto(`${base}/competitions`);
  await expect(page.getByRole('link', { name: 'Premier League' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New competition' })).toHaveCount(0);
  await page.goto(`${base}/competitions/${competitionId}`);
  await expect(form(page, 'New season')).toHaveCount(0);
  await page.goto(`${base}/seasons/${season.id}`);
  await expect(page.getByRole('link', { name: 'Managed FC' })).toBeVisible();
  await expect(form(page, 'New division')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Table settings' })).toHaveCount(0);
  await page.goto(`${base}/divisions/${division.id}`);
  await expect(page.getByText('Managed FC')).toBeVisible();
  await expect(form(page, 'Division teams')).toHaveCount(0);
  await expect(form(page, 'Generate fixtures')).toHaveCount(0);
  await page.goto(`${base}/teams/${team!.id}`);
  await expect(page.getByRole('heading', { name: 'Managed FC' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Archive team' })).toHaveCount(0);

  await join('FAN');
  await page.goto(`${squadUrl}?q=moyo`);
  await expect(page.getByRole('list', { name: 'Squad members' })).toContainText('Tino Moyo');
  await expect(form(page, 'Squad')).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search players' })).toHaveCount(0);
});

test('a scorer sees competitions read-only, squads aside; unknown or foreign ids are not found', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('ro');
  const other = await leagueWithOwner('ro-other');
  const teams = await createTeams(owner.api, org.id, ['Read FC', 'Only FC']);
  const { competitionId, season, division } = await seasonWithDivision(owner.api, org.id);
  await owner.api.competitions.setEntries(
    org.id,
    division.id,
    teams.map((t) => t.id),
  );
  const theirs = await seasonWithDivision(other.owner.api, other.org.id);

  const scorer = await makeUser('cp', 'scorer');
  const link = await inviteAndReadLink(owner.api, org.id, scorer.email, 'SCORER');
  await login(page, scorer.email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  const base = `/en/orgs/${org.id}`;
  await page.goto(`${base}/competitions`);
  await expect(page.getByRole('link', { name: 'Premier League' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New competition' })).toHaveCount(0);
  await page.goto(`${base}/competitions/new`);
  await expect(page).toHaveURL(`${base}/competitions`);
  await page.goto(`${base}/competitions/${competitionId}`);
  await expect(form(page, 'New season')).toHaveCount(0);
  await page.goto(`${base}/seasons/${season.id}`);
  await expect(form(page, 'New division')).toHaveCount(0);
  await page.goto(`${base}/divisions/${division.id}`);
  await expect(page.getByRole('heading', { name: 'Main', level: 2 })).toBeVisible();
  await expect(page.getByText('Read FC')).toBeVisible();
  await expect(form(page, 'Division teams')).toHaveCount(0);
  await expect(form(page, 'Generate fixtures')).toHaveCount(0);
  await page.goto(`${base}/seasons/${season.id}/teams/${teams[0]!.id}`);
  // Squads are the exception: whoever sets lineups may edit them, as in the API.
  await expect(form(page, 'Squad')).toBeVisible();

  // Unknown ids, and ids of another org's rows, are the same 404.
  for (const path of [
    `${base}/competitions/missing`,
    `${base}/competitions/${theirs.competitionId}`,
    `${base}/seasons/missing`,
    `${base}/seasons/${theirs.season.id}`,
    `${base}/divisions/missing`,
    `${base}/divisions/${theirs.division.id}`,
    `${base}/divisions/${theirs.division.id}/fixtures`,
    `${base}/divisions/missing/fixtures`,
    `${base}/seasons/${season.id}/teams/missing`,
    `${base}/seasons/missing/teams/${teams[0]!.id}`,
    `${base}/seasons/${theirs.season.id}/teams/${teams[0]!.id}`,
    `${base}/competitions/${'a'.repeat(30)}`,
  ]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' }), path).toBeVisible();
  }
  // A team of another sport has no squad in this season.
  const [rugby] = await createTeams(owner.api, org.id, ['Rugby Side'], 'rugby');
  const res = await page.goto(`${base}/seasons/${season.id}/teams/${rugby!.id}`);
  expect(res?.status()).toBe(404);
});
