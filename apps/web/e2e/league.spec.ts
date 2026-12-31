import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import type { ApiClient, DivisionView, FixtureView, SeasonView, TeamView } from '@ss/sdk';
import {
  clock,
  inviteAndReadLink,
  leagueWithOwner as makeLeague,
  login,
  memberViaApi,
  registerViaApi as makeUser,
  scoreOnPhone,
} from './helpers';
import { WEB_URL } from './servers.cjs';

const leagueWithOwner = (tag: string) => makeLeague('lg', tag);

const form = (scope: Page | Locator, name: string) => scope.getByRole('form', { name });

interface League {
  season: SeasonView;
  division: DivisionView;
  teams: TeamView[];
  fixtures: FixtureView[];
}

/** A one-division league of one sport with a single round of fixtures, built through the API. */
async function league(
  api: ApiClient,
  orgId: string,
  sport: string,
  names: (string | { name: string; ageGroup: string })[],
): Promise<League> {
  const teams = await Promise.all(
    names.map((name) =>
      api.teams.create(orgId, {
        ...(typeof name === 'string' ? { name } : name),
        sport,
        gender: 'MEN',
      }),
    ),
  );
  const competition = await api.competitions.create(orgId, { name: 'Premier League', sport });
  const season = await api.competitions.createSeason(orgId, competition.id, {
    name: '2027',
    startsOn: '2027-03-01',
    endsOn: '2027-11-30',
  });
  const division = await api.competitions.createDivision(orgId, season.id, { name: 'Main' });
  await api.competitions.setEntries(
    orgId,
    division.id,
    teams.map((t) => t.id),
  );
  await api.fixtures.generate(orgId, division.id, {
    doubleRound: false,
    firstRoundDate: '2027-03-06',
    daysBetweenRounds: 7,
    kickoffTime: '15:00',
    useHomeVenues: false,
  });
  const { items } = await api.fixtures.list(orgId, division.id, { limit: 100 });
  return { season, division, teams, fixtures: items };
}

/** The generator picks who is at home, so a fixture is found by its pair of teams. */
function between(fixtures: FixtureView[], a: string, b: string): FixtureView {
  const found = fixtures.find(
    (f) => (f.home.name === a && f.away.name === b) || (f.home.name === b && f.away.name === a),
  );
  if (!found) throw new Error(`No fixture between ${a} and ${b}`);
  return found;
}

/** Fills each team's fields (`Score`, `Tries`...) wherever the team plays, and saves. */
async function enterResult(
  page: Page,
  orgId: string,
  fixture: FixtureView,
  sides: Record<string, Record<string, number>>,
) {
  await page.goto(`/en/orgs/${orgId}/fixtures/${fixture.id}`);
  const result = form(page, 'Result');
  for (const [team, fields] of Object.entries(sides)) {
    const group = result.getByRole('group', { name: team });
    for (const [label, value] of Object.entries(fields)) {
      await group.getByLabel(label, { exact: true }).fill(String(value));
    }
  }
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
}

/** The standings table of one tab as `Team -> {column label -> cell}`, in table order. */
async function rows(page: Page, tab = 'Overall') {
  const table = page.getByRole('table', { name: tab, exact: true });
  if ((await table.count()) === 0) return [];
  return table.evaluate((el) => {
    const heads = [...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
    return [...el.querySelectorAll('tbody tr')].map((tr) => {
      const cells = [...tr.querySelectorAll('th, td')].map((c) => c.textContent?.trim() ?? '');
      return Object.fromEntries(heads.map((h, i) => [h, cells[i] ?? '']));
    });
  });
}

/** `Team:value` per row, in table order. The page refreshes itself while the table is stale. */
const column = (page: Page, label: string, tab?: string) => async () =>
  (await rows(page, tab)).map((r) => `${r.Team}:${r[label]}`);

test('a league journey: results, a correction, clearing, postponing and table settings', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('journey');
  const { season, division, fixtures } = await league(owner.api, org.id, 'football', [
    'Dynamos FC',
    'Highlanders FC',
    'CAPS United',
    'Ngezi Platinum',
  ]);
  const base = `/en/orgs/${org.id}`;
  await login(page, owner.email);

  const first = between(fixtures, 'Dynamos FC', 'Highlanders FC');
  const second = between(fixtures, 'CAPS United', 'Ngezi Platinum');
  await enterResult(page, org.id, first, {
    'Dynamos FC': { Score: 2 },
    'Highlanders FC': { Score: 0 },
  });
  await enterResult(page, org.id, second, {
    'CAPS United': { Score: 1 },
    'Ngezi Platinum': { Score: 1 },
  });

  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect(page.getByRole('heading', { name: 'Standings', level: 2 })).toBeVisible();
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual(['Dynamos FC:3', 'CAPS United:1', 'Ngezi Platinum:1', 'Highlanders FC:0']);
  expect((await rows(page))[0]).toMatchObject({
    Pos: '1',
    Played: '1',
    Won: '1',
    Form: 'W',
    Streak: 'W1',
  });
  await expect(page.getByRole('status')).toHaveCount(0);
  // Home and Away tabs are views of the same snapshot.
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Home', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect.poll(async () => (await rows(page, 'Home')).length).toBe(4);

  // A completed fixture offers no status change: its result has to be cleared first.
  await page.goto(`${base}/fixtures/${first.id}`);
  await expect(page.getByRole('button', { name: 'Postpone' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel fixture' })).toHaveCount(0);
  // The saved result is in the form; correcting it replaces it.
  const dynamos = form(page, 'Result').getByRole('group', { name: 'Dynamos FC' });
  await expect(dynamos.getByLabel('Score')).toHaveValue(
    first.home.name === 'Dynamos FC' ? '2' : '0',
  );
  await enterResult(page, org.id, first, {
    'Dynamos FC': { Score: 0 },
    'Highlanders FC': { Score: 1 },
  });

  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual(['Highlanders FC:3', 'CAPS United:1', 'Ngezi Platinum:1', 'Dynamos FC:0']);
  // No double counting: one match each, not two.
  expect(await column(page, 'Played')()).toEqual([
    'Highlanders FC:1',
    'CAPS United:1',
    'Ngezi Platinum:1',
    'Dynamos FC:1',
  ]);

  // Clear the draw, then postpone it: nobody has played it.
  await page.goto(`${base}/fixtures/${second.id}`);
  await page.getByRole('button', { name: 'Clear result' }).click();
  await page.getByRole('button', { name: 'Yes, clear the result' }).click();
  await expect(page.getByRole('button', { name: 'Postpone' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear result' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Postpone' }).click();
  await expect(page.getByText('Postponed', { exact: true })).toBeVisible();
  await expect(form(page, 'Result')).toHaveCount(0);
  await expect(page.getByText("This fixture can't take a result")).toBeVisible();
  // Only the moves that are valid from Postponed.
  await expect(page.getByRole('button', { name: 'Reinstate' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel fixture' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Postpone' })).toHaveCount(0);

  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect
    .poll(column(page, 'Played'), { timeout: 30_000 })
    .toEqual(['Highlanders FC:1', 'CAPS United:0', 'Ngezi Platinum:0', 'Dynamos FC:1']);
  expect(await column(page, 'Points')()).toEqual([
    'Highlanders FC:3',
    'CAPS United:0',
    'Ngezi Platinum:0',
    'Dynamos FC:0',
  ]);

  // Table settings: an equation that does not compile is reported at its place.
  await page.getByRole('link', { name: 'Table settings' }).click();
  await expect(page).toHaveURL(`${base}/seasons/${season.id}/table`);
  await expect(page.getByText('does not change the points by itself')).toBeVisible();
  const settings = form(page, 'Table settings');
  await settings.getByLabel('Points', { exact: true }).fill('W*3 + BONUS');
  await settings.getByRole('button', { name: 'Save table settings' }).click();
  await expect(settings.getByRole('alert').first()).toHaveText(
    'There is a problem with an equation in the table configuration',
  );
  const points = settings
    .getByRole('listitem')
    .filter({ has: page.getByLabel('Points', { exact: true }) });
  await expect(points.getByText('Problem at character 7')).toBeVisible();
  // The expression as typed, with the caret under the 0-based position 6 (the B of BONUS).
  expect(await points.getByTestId('caret').evaluate((el) => el.textContent)).toBe(
    'W*3 + BONUS\n      ^',
  );
  await expect(settings.getByLabel('Points', { exact: true })).toHaveValue('W*3 + BONUS');
  // Other columns show no problem.
  await expect(settings.getByTestId('caret')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Reset to sport default' })).toHaveCount(0);

  // A valid change is saved and used by the standings; resetting returns to the sport's table.
  await settings.getByLabel('Points', { exact: true }).fill('W*2 + D');
  await settings.getByRole('button', { name: 'Save table settings' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await expect(settings.getByLabel('Points', { exact: true })).toHaveValue('W*2 + D');
  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual(['Highlanders FC:2', 'CAPS United:0', 'Ngezi Platinum:0', 'Dynamos FC:0']);
  await page.goto(`${base}/seasons/${season.id}/table`);
  await page.getByRole('button', { name: 'Reset to sport default' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await expect(form(page, 'Table settings').getByLabel('Points', { exact: true })).toHaveValue(
    'W*3 + D',
  );
  await expect(page.getByRole('button', { name: 'Reset to sport default' })).toHaveCount(0);
  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual(['Highlanders FC:3', 'CAPS United:0', 'Ngezi Platinum:0', 'Dynamos FC:0']);
});

test('a rugby result carries tries into the bonus points', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('rugby');
  const { division, fixtures } = await league(owner.api, org.id, 'rugby', [
    'Harare Sports Club',
    'Old Hararians',
  ]);
  await login(page, owner.email);
  await enterResult(page, org.id, fixtures[0]!, {
    'Harare Sports Club': { Score: 31, Tries: 5 },
    'Old Hararians': { Score: 24, Tries: 4 },
  });
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}/standings`);
  await expect
    .poll(column(page, 'League points'), { timeout: 30_000 })
    .toEqual(['Harare Sports Club:5', 'Old Hararians:2']);
  const [winner] = await rows(page);
  expect(winner).toMatchObject({ 'Tries for': '5', 'Try bonus': '1', 'Losing bonus': '0' });

  // The same table in Shona: its labels fall back to English where untranslated.
  await page.goto(`/sn/orgs/${org.id}/divisions/${division.id}/standings`);
  await expect(page.getByRole('table', { name: 'Overall', exact: true })).toBeVisible();
  expect(await column(page, 'League points')()).toEqual([
    'Harare Sports Club:5',
    'Old Hararians:2',
  ]);
});

test('a scorer enters results but cannot change status, adjust or edit the table', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('roles');
  const { season, division, teams, fixtures } = await league(owner.api, org.id, 'football', [
    'Alpha FC',
    'Bravo FC',
  ]);
  const [fixture] = fixtures;
  const base = `/en/orgs/${org.id}`;
  const scorer = await makeUser('lg', 'scorer');
  const link = await inviteAndReadLink(owner.api, org.id, scorer.email, 'SCORER');
  await login(page, scorer.email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  await page.goto(`${base}/fixtures/${fixture!.id}`);
  await expect(page.getByRole('button', { name: 'Postpone' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancel fixture' })).toHaveCount(0);
  // A server error is shown translated, and what was typed stays.
  const result = form(page, 'Result');
  await result.getByRole('group', { name: fixture!.home.name }).getByLabel('Score').fill('100000');
  await result.getByRole('group', { name: fixture!.away.name }).getByLabel('Score').fill('1');
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(result.getByRole('alert')).toHaveText(
    'Each side needs a whole-number score from 0 to 99999, plus only the fields this sport uses',
  );
  await expect(
    result.getByRole('group', { name: fixture!.home.name }).getByLabel('Score'),
  ).toHaveValue('100000');
  await expect(page.getByRole('button', { name: 'Clear result' })).toHaveCount(0);
  await result.getByRole('group', { name: fixture!.home.name }).getByLabel('Score').fill('3');
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear result' }).click();
  await page.getByRole('button', { name: 'Yes, clear the result' }).click();
  await expect(page.getByRole('button', { name: 'Yes, clear the result' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear result' })).toHaveCount(0);

  // An admin adjusts the table; the scorer sees the adjustment but has no form for it.
  await owner.api.standings.addAdjustment(org.id, division.id, {
    teamId: teams[0]!.id,
    column: 'PTS',
    delta: -2,
    reason: 'Fielded an ineligible player',
  });
  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect(page.getByRole('list', { name: 'Adjustments' })).toContainText(
    'Fielded an ineligible player',
  );
  await expect(page.getByRole('list', { name: 'Adjustments' })).toContainText('-2');
  await expect(form(page, 'Add adjustment')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Table settings' })).toHaveCount(0);
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual(['Bravo FC:0', 'Alpha FC:-2']);

  // Nor may a scorer delete the fixture list, even by typing the URL.
  await page.goto(`${base}/divisions/${division.id}/fixtures?delete=1`);
  await expect(page.getByRole('heading', { name: 'Fixtures', level: 2 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Delete fixtures' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Yes, delete all fixtures' })).toHaveCount(0);

  // Table settings are read-only for a scorer.
  await page.goto(`${base}/seasons/${season.id}/table`);
  await expect(form(page, 'Table settings')).toHaveCount(0);
  await expect(page.getByText('W*3 + D')).toBeVisible();
});

test('an admin adds an adjustment from the standings page', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('adjust');
  const { division } = await league(owner.api, org.id, 'football', ['Alpha FC', 'Bravo FC']);
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}/standings`);
  await expect(page.getByRole('link', { name: 'Table settings' })).toBeVisible();
  const adjust = form(page, 'Add adjustment');
  await expect(adjust.getByLabel('Column').locator('option')).toHaveText([
    'Played',
    'Won',
    'Drawn',
    'Lost',
    'Goals for',
    'Goals against',
    'Points',
  ]);
  await adjust.getByLabel('Team').selectOption({ label: 'Bravo FC (Men)' });
  await adjust.getByLabel('Column').selectOption('PTS');
  await adjust.getByLabel('Change').fill('3');
  await adjust.getByLabel('Reason').fill('Walkover awarded');
  await adjust.getByRole('button', { name: 'Add adjustment' }).click();
  await expect(page.getByRole('list', { name: 'Adjustments' })).toContainText('Walkover awarded');
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual(['Bravo FC:3', 'Alpha FC:0']);

  // A zero change is refused by the form's own check, keeping what was typed.
  await adjust.getByLabel('Change').fill('0');
  await adjust.getByLabel('Reason').fill('Nothing');
  await adjust.getByRole('button', { name: 'Add adjustment' }).click();
  await expect(adjust.getByRole('alert')).toHaveText('Please check the form and try again.');
  await expect(adjust.getByLabel('Reason')).toHaveValue('Nothing');
});

test('a refused adjustment keeps the chosen team and column, and the retry stores them', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('retry');
  const { division, teams } = await league(owner.api, org.id, 'football', ['Alpha FC', 'Bravo FC']);
  const bravo = teams.find((t) => t.name === 'Bravo FC')!;
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/divisions/${division.id}/standings`);
  const adjust = form(page, 'Add adjustment');
  // Neither is the first option of its list.
  await adjust.getByLabel('Team').selectOption(bravo.id);
  await adjust.getByLabel('Column').selectOption('PTS');
  await adjust.getByLabel('Reason').fill('Walkover awarded');
  // Twice: the second failure posts the same choices as the first.
  for (let i = 0; i < 2; i++) {
    await adjust.getByLabel('Change').fill('0');
    const posted = page.waitForResponse((r) => r.request().method() === 'POST');
    await adjust.getByRole('button', { name: 'Add adjustment' }).click();
    await posted;
    await expect(adjust.getByRole('button', { name: 'Add adjustment' })).toBeEnabled();
    await expect(adjust.getByRole('alert')).toBeVisible();
    await expect(adjust.getByLabel('Team')).toHaveValue(bravo.id);
    await expect(adjust.getByLabel('Column')).toHaveValue('PTS');
  }
  await adjust.getByLabel('Change').fill('3');
  await adjust.getByRole('button', { name: 'Add adjustment' }).click();
  await expect(page.getByRole('list', { name: 'Adjustments' })).toContainText('Walkover awarded');
  await expect(adjust.getByRole('alert')).toHaveCount(0);
  const stored = await owner.api.standings.adjustments(org.id, division.id);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ teamId: bravo.id, column: 'PTS', delta: 3 });
});

test('an admin reschedules a postponed match; a scorer is not told to reinstate it', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('resched');
  const venue = await owner.api.venues.create(org.id, { name: 'Barbourfields' });
  const { fixtures } = await league(owner.api, org.id, 'football', ['Alpha FC', 'Bravo FC']);
  const fixture = fixtures[0]!;
  const url = `/en/orgs/${org.id}/fixtures/${fixture.id}`;
  await login(page, owner.email);
  await page.goto(url);
  const reschedule = form(page, 'Date and venue');
  // Prefilled in the org's time zone (15:00 in Harare is 13:00 UTC).
  await expect(reschedule.getByLabel('Date')).toHaveValue('2027-03-06');
  await expect(reschedule.getByLabel('Kickoff time')).toHaveValue('15:00');
  await expect(reschedule.getByLabel('Venue')).toHaveValue('');
  await expect(reschedule.getByText('Africa/Harare')).toBeVisible();

  await page.getByRole('button', { name: 'Postpone' }).click();
  await expect(page.getByText('Postponed', { exact: true })).toBeVisible();
  await expect(reschedule.getByText('puts it back on the schedule')).toBeVisible();

  // Only the venue: the match has no new date, so it stays postponed.
  await reschedule.getByLabel('Venue').selectOption(venue.id);
  await reschedule.getByRole('button', { name: 'Save date and venue' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(page.getByText('Postponed', { exact: true })).toBeVisible();
  expect(await owner.api.fixtures.get(org.id, fixture.id)).toMatchObject({
    status: 'POSTPONED',
    kickoffAt: '2027-03-06T13:00:00.000Z',
    venue: { id: venue.id },
  });

  // A refused save keeps what was typed and changes nothing.
  await reschedule.getByLabel('Date').fill('');
  await reschedule.getByLabel('Kickoff time').fill('18:30');
  await reschedule.getByRole('button', { name: 'Save date and venue' }).click();
  await expect(reschedule.getByRole('alert')).toBeVisible();
  await expect(reschedule.getByLabel('Kickoff time')).toHaveValue('18:30');
  await expect(reschedule.getByLabel('Venue')).toHaveValue(venue.id);

  await reschedule.getByLabel('Date').fill('2027-08-14');
  await reschedule.getByRole('button', { name: 'Save date and venue' }).click();
  await expect(page.getByText('Aug 14, 2027, 18:30')).toBeVisible();
  await expect(page.getByText('Scheduled', { exact: true })).toBeVisible();
  await expect(form(page, 'Result')).toBeVisible();
  expect(await owner.api.fixtures.get(org.id, fixture.id)).toMatchObject({
    status: 'SCHEDULED',
    kickoffAt: '2027-08-14T16:30:00.000Z',
    venue: { id: venue.id },
  });

  // Abandoning by mistake can be undone.
  await page.getByRole('button', { name: 'Abandon match' }).click();
  await expect(page.getByText('Abandoned', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reinstate' }).click();
  await expect(page.getByText('Scheduled', { exact: true })).toBeVisible();

  // A scorer has no reschedule form, and no advice to do what only an admin can.
  await owner.api.fixtures.update(org.id, fixture.id, { status: 'POSTPONED' });
  const scorer = await makeUser('lg', 'resched-scorer');
  const link = await inviteAndReadLink(owner.api, org.id, scorer.email, 'SCORER');
  await page.context().clearCookies();
  await login(page, scorer.email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);
  await page.goto(url);
  await expect(page.getByText('It can take a result once an admin')).toBeVisible();
  await expect(page.getByText(/reinstate/i)).toHaveCount(0);
  await expect(form(page, 'Date and venue')).toHaveCount(0);
});

test("changing only the venue does not undo another admin's new date", async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('stale');
  const [first, second] = await Promise.all(
    ['Barbourfields', 'Rufaro'].map((name) => owner.api.venues.create(org.id, { name })),
  );
  const { fixtures } = await league(owner.api, org.id, 'football', ['Alpha FC', 'Bravo FC']);
  const fixture = fixtures[0]!;
  const url = `/en/orgs/${org.id}/fixtures/${fixture.id}`;
  const stored = () => owner.api.fixtures.get(org.id, fixture.id);
  const move = (kickoffDate: string, kickoffTime: string) =>
    owner.api.fixtures.update(org.id, fixture.id, { kickoffDate, kickoffTime });
  await login(page, owner.email);
  await page.goto(url);
  const reschedule = form(page, 'Date and venue');
  const save = reschedule.getByRole('button', { name: 'Save date and venue' });

  // Another admin moves the match while this page is open.
  await move('2027-04-10', '16:00');
  await reschedule.getByLabel('Venue').selectOption(first!.id);
  // A refused save still knows what the form was filled with.
  await reschedule.getByLabel('Date').fill('');
  await save.click();
  await expect(reschedule.getByRole('alert')).toBeVisible();
  await reschedule.getByLabel('Date').fill('2027-03-06');
  await save.click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  expect(await stored()).toMatchObject({
    kickoffAt: '2027-04-10T14:00:00.000Z',
    venue: { id: first!.id },
  });
  await expect(reschedule.getByLabel('Date')).toHaveValue('2027-04-10');

  // And the other way round: a new time leaves the venue and date someone else chose.
  await owner.api.fixtures.update(org.id, fixture.id, { venueId: second!.id });
  await move('2027-04-17', '16:00');
  await reschedule.getByLabel('Kickoff time').fill('17:30');
  await save.click();
  await expect(reschedule.getByLabel('Date')).toHaveValue('2027-04-17');
  expect(await stored()).toMatchObject({
    kickoffAt: '2027-04-17T15:30:00.000Z',
    venue: { id: second!.id },
  });

  // The same without JavaScript, through a refused save as well.
  const context = await browser.newContext({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    const plain = await context.newPage();
    await plain.goto(url);
    const plainForm = form(plain, 'Date and venue');
    const plainSave = plainForm.getByRole('button', { name: 'Save date and venue' });
    await plainForm.getByLabel('Venue').selectOption(first!.id);
    await plainForm.getByLabel('Kickoff time').fill('');
    await plainSave.click();
    await expect(plainForm.getByRole('alert')).toBeVisible();
    await expect(plainForm.getByLabel('Venue')).toHaveValue(first!.id);
    await plainForm.getByLabel('Kickoff time').fill('17:30');
    await plainSave.click();
    await expect(plain.getByRole('status')).toHaveText('Saved');
    expect(await stored()).toMatchObject({
      kickoffAt: '2027-04-17T15:30:00.000Z',
      venue: { id: first!.id },
    });

    // The match moves again before a refused save: the error still shows.
    await move('2027-05-08', '16:00');
    await plainForm.getByLabel('Venue').selectOption(second!.id);
    await plainForm.getByLabel('Date').fill('');
    await plainSave.click();
    await expect(plainForm.getByRole('alert')).toBeVisible();
    await expect(plainForm.getByLabel('Venue')).toHaveValue(second!.id);
    await plainForm.getByLabel('Date').fill('2027-04-17');
    await plainSave.click();
    await expect(plain.getByRole('status')).toHaveText('Saved');
    expect(await stored()).toMatchObject({
      kickoffAt: '2027-05-08T14:00:00.000Z',
      venue: { id: second!.id },
    });
    await expect(plainForm.getByLabel('Date')).toHaveValue('2027-05-08');
  } finally {
    await context.close();
  }
});

test('an error after a successful save hides "Saved"', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('saved');
  const { fixtures } = await league(owner.api, org.id, 'football', ['Alpha FC', 'Bravo FC']);
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/fixtures/${fixtures[0]!.id}`);
  const reschedule = form(page, 'Date and venue');
  const save = reschedule.getByRole('button', { name: 'Save date and venue' });
  // Saving what is there already is fine.
  await save.click();
  await expect(page.getByRole('status')).toHaveText('Saved');

  await reschedule.getByLabel('Date').fill('');
  await save.click();
  await expect(reschedule.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);

  await reschedule.getByLabel('Date').fill('2027-03-06');
  await save.click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(reschedule.getByRole('alert')).toHaveCount(0);
});

test('an admin deletes a wrong fixture list after confirming, and can generate again', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('delete');
  const { division, fixtures } = await league(owner.api, org.id, 'football', [
    'Alpha FC',
    'Bravo FC',
    'Cedar FC',
    'Dune FC',
  ]);
  const url = `/en/orgs/${org.id}/divisions/${division.id}/fixtures`;
  const count = async () =>
    (await owner.api.fixtures.list(org.id, division.id, { limit: 100 })).items.length;
  await login(page, owner.email);

  // With a result entered the list is refused, and nothing is deleted.
  await owner.api.fixtures.setResult(org.id, fixtures[0]!.id, {
    home: { score: 1 },
    away: { score: 0 },
  });
  await page.goto(url);
  await page.getByRole('link', { name: 'Delete fixtures' }).click();
  const confirm = page.getByRole('region', { name: 'Delete all fixtures?' });
  await expect(confirm).toContainText('all fixtures in this division (6)');
  await expect(confirm).toContainText('lineups');
  expect(await count()).toBe(6);
  await confirm.getByRole('button', { name: 'Yes, delete all fixtures' }).click();
  await expect(confirm.getByRole('alert')).toHaveText(
    "These fixtures can't be deleted because at least one has a result or match events",
  );
  expect(await count()).toBe(6);
  await confirm.getByRole('link', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);

  // Nor while a match is being played, even before anything has happened in it.
  await owner.api.fixtures.clearResult(org.id, fixtures[0]!.id);
  await scoreOnPhone(owner, org, fixtures[1]!.id, 'phone-1', [clock(1)]);
  await page.getByRole('link', { name: 'Delete fixtures' }).click();
  await confirm.getByRole('button', { name: 'Yes, delete all fixtures' }).click();
  await expect(confirm.getByRole('alert')).toHaveText(
    "These fixtures can't be deleted because a match is being played. Finish or abandon it first.",
  );
  expect(await count()).toBe(6);
  await owner.api.fixtures.update(org.id, fixtures[1]!.id, { status: 'ABANDONED' });
  await confirm.getByRole('link', { name: 'Cancel' }).click();
  await page.getByRole('link', { name: 'Delete fixtures' }).click();
  await confirm.getByRole('button', { name: 'Yes, delete all fixtures' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/divisions/${division.id}`);
  await expect(form(page, 'Generate fixtures')).toBeVisible();
  expect(await count()).toBe(0);
  await page.goto(`${url}?delete=1`);
  await expect(page.getByText('No fixtures yet.')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Delete fixtures' })).toHaveCount(0);
});

test('teams that share a name are told apart wherever both can appear', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('names');
  const { season, division, teams, fixtures } = await league(owner.api, org.id, 'football', [
    'Dynamos',
    { name: 'Dynamos', ageGroup: 'U19' },
    'Zebra FC',
  ]);
  const senior = 'Dynamos (Men)';
  const junior = 'Dynamos (Men · U19)';
  const juniorId = teams.find((t) => t.ageGroup === 'U19')!.id;
  const base = `/en/orgs/${org.id}`;
  await login(page, owner.email);

  // The checklist and the adjustment dropdown show the detail for every team.
  await page.goto(`${base}/divisions/${division.id}`);
  await expect(form(page, 'Division teams').getByRole('listitem')).toHaveText([
    /^Dynamos\s*Men( · U19)?$/,
    /^Dynamos\s*Men( · U19)?$/,
    /^Zebra FC\s*Men$/,
  ]);
  await expect(form(page, 'Division teams').getByLabel('Dynamos Men · U19')).toBeChecked();

  // Fixtures, squads and the table add it only to the shared name.
  await page.goto(`${base}/divisions/${division.id}/fixtures`);
  const names = await page.getByRole('link', { name: / v / }).allTextContents();
  expect(names.flatMap((n) => n.split(' v ')).sort()).toEqual(
    [senior, senior, junior, junior, 'Zebra FC', 'Zebra FC'].sort(),
  );
  const derby = fixtures.find((f) => f.home.name === f.away.name)!;
  await page.goto(`${base}/fixtures/${derby.id}`);
  const result = form(page, 'Result');
  await expect(result.getByRole('group', { name: senior })).toHaveCount(1);
  await expect(result.getByRole('group', { name: junior })).toHaveCount(1);
  await result.getByRole('group', { name: senior }).getByLabel('Score').fill('0');
  await result.getByRole('group', { name: junior }).getByLabel('Score').fill('2');
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');

  await page.goto(`${base}/seasons/${season.id}`);
  await expect(page.getByRole('list', { name: 'Squads' }).getByRole('link')).toHaveCount(3);
  await page.getByRole('list', { name: 'Squads' }).getByRole('link', { name: junior }).click();
  await expect(page).toHaveURL(`${base}/seasons/${season.id}/teams/${juniorId}`);
  await expect(page.getByText('Men · U19', { exact: true })).toBeVisible();

  await page.goto(`${base}/divisions/${division.id}/standings`);
  await expect
    .poll(column(page, 'Points'), { timeout: 30_000 })
    .toEqual([`${junior}:3`, 'Zebra FC:0', `${senior}:0`]);
  const adjust = form(page, 'Add adjustment');
  await adjust.getByLabel('Team').selectOption({ label: junior });
  await adjust.getByLabel('Column').selectOption('PTS');
  await adjust.getByLabel('Change').fill('-1');
  await adjust.getByLabel('Reason').fill('Late team sheet');
  await adjust.getByRole('button', { name: 'Add adjustment' }).click();
  await expect(page.getByRole('list', { name: 'Adjustments' })).toContainText(`${junior}: -1`);
  expect(await owner.api.standings.adjustments(org.id, division.id)).toMatchObject([
    { teamId: juniorId, delta: -1 },
  ]);
});

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test('the admin match page says who is scoring, and shows events and sign-offs', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('details');
  const { fixtures } = await league(owner.api, org.id, 'football', ['Alpha FC', 'Bravo FC']);
  const fixture = fixtures[0]!;
  const { home, away } = fixture;
  const url = `/en/orgs/${org.id}/fixtures/${fixture.id}`;
  const scorer = await memberViaApi(owner, org, 'Rudo Scorer', 'SCORER');
  const player = async (firstName: string, teamId: string) => {
    const { id } = await owner.api.players.create(org.id, {
      firstName,
      lastName: 'Moyo',
      gender: 'MALE',
    });
    await owner.api.fixtures.setLineup(org.id, fixture.id, teamId, [
      { playerId: id, starter: true, position: 'FWD' },
    ]);
    return id;
  };
  const [tendai, farai] = [await player('Tendai', home.id), await player('Farai', away.id)];
  await login(page, owner.email);
  await page.goto(url);
  await expect(page.getByText('is scoring')).toHaveCount(0);
  await expect(region(page, 'Match events')).toContainText('No events yet.');
  await expect(region(page, 'Sign-offs')).toContainText('Nobody has signed off yet.');

  const wrong = randomUUID();
  const goal = { kind: 'event' as const, type: 'goal', playerId: tendai };
  await scoreOnPhone(scorer, org, fixture.id, 'phone-1', [
    clock(1),
    { ...goal, opId: wrong, teamId: home.id, period: 1, clockMs: 11 * 60_000 },
    { kind: 'void', eventOpId: wrong },
    {
      ...goal,
      playerId: farai,
      teamId: away.id,
      period: 1,
      clockMs: 11 * 60_000,
      replaces: { eventOpId: wrong },
    },
    clock(2),
    { ...goal, teamId: home.id, period: 2, clockMs: 46 * 60_000 },
    // Logged late: stoppage time of the first half comes before the second.
    { ...goal, teamId: home.id, period: 1, clockMs: 47 * 60_000 },
  ]);
  await page.goto(url);
  await expect(page.getByText('Rudo Scorer is scoring this match on a phone.')).toBeVisible();
  await expect(region(page, 'Match events').getByRole('listitem')).toHaveText([
    `12'Goal · Tendai Moyo${home.name}Removed, no longer counts`,
    `12'Goal · Farai Moyo${away.name}`,
    `45+3'Goal · Tendai Moyo${home.name}`,
    `47'Goal · Tendai Moyo${home.name}`,
  ]);
  expect(await page.content()).not.toContain('phone-1');

  // A referee may not see the names of other members.
  const referee = await memberViaApi(owner, org, 'referee', 'REFEREE');
  const context = await browser.newContext({ baseURL: WEB_URL });
  try {
    const other = await context.newPage();
    await login(other, referee.email);
    await other.goto(url);
    await expect(other.getByRole('heading', { name: `${home.name} v ${away.name}` })).toBeVisible();
    expect(await other.content()).not.toMatch(/Rudo|is scoring/);
  } finally {
    await context.close();
  }

  await scoreOnPhone(scorer, org, fixture.id, 'phone-1', [
    { kind: 'finish' },
    { kind: 'signOff', role: 'REFEREE', name: 'Ref Dube', homeScore: 2, awayScore: 1 },
    { kind: 'signOff', role: 'HOME_CAPTAIN', name: 'Cap Ncube', homeScore: 2, awayScore: 1 },
  ]);
  await page.goto(url);
  await expect(page.getByText('is scoring')).toHaveCount(0);
  await expect(region(page, 'Sign-offs').getByRole('listitem')).toHaveText([
    new RegExp(`^Captain of ${home.name}: Cap Ncube.*\\d{2}:\\d{2}$`),
    /^Referee: Ref Dube.*\d{2}:\d{2}$/,
  ]);
});

/** Runs `use` twice for a signed-in person: with JavaScript, then without. */
async function bothWays(
  page: Page,
  browser: Browser,
  use: (page: Page, way: 0 | 1) => Promise<void>,
) {
  await test.step('with JavaScript', () => use(page, 0));
  const plain = await browser.newContext({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    await test.step('without JavaScript', async () => use(await plain.newPage(), 1));
  } finally {
    await plain.close();
  }
}

const FOUR = ['Alpha FC', 'Bravo FC', 'Coal FC', 'Delta FC'];
const saved = (page: Page) => page.getByRole('status').filter({ hasText: 'Saved' });
const scoreOf = (page: Page, team: string) =>
  form(page, 'Result').getByRole('group', { name: team }).getByLabel('Score');

async function typeScores(page: Page, { home, away }: FixtureView, h: number, a: number) {
  await scoreOf(page, home.name).fill(String(h));
  await scoreOf(page, away.name).fill(String(a));
}
async function expectScores(page: Page, { home, away }: FixtureView, h: number, a: number) {
  await expect(scoreOf(page, home.name)).toHaveValue(String(h));
  await expect(scoreOf(page, away.name)).toHaveValue(String(a));
}

/** `[status, home score, away score, sign-offs, who runs the clock]` as the server has them. */
const storedOf = (api: ApiClient, orgId: string, id: string) => async () => {
  const { fixture, state } = await api.scoring.pack(orgId, id);
  return [
    fixture.status,
    fixture.homeResult?.score,
    fixture.awayResult?.score,
    state.signOffs.length,
    state.clockPhone?.name,
  ];
};
const SIGNED = { kind: 'signOff' as const, role: 'REFEREE' as const, name: 'Ref Dube' };

test('typing a result while a phone is scoring asks for confirmation first', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('confirm');
  const first = await memberViaApi(owner, org, 'Rudo Scorer', 'SCORER');
  const second = await memberViaApi(owner, org, 'Farai Scorer', 'SCORER');
  const { fixtures } = await league(owner.api, org.id, 'football', FOUR);
  await login(page, owner.email);
  await bothWays(page, browser, async (on, way) => {
    const fixture = fixtures[way]!;
    const { id } = fixture;
    const stored = storedOf(owner.api, org.id, id);
    await scoreOnPhone(first, org, id, 'phone-1', [clock(1)]);
    await on.goto(`/en/orgs/${org.id}/fixtures/${id}`);
    const result = form(on, 'Result');
    await typeScores(on, fixture, 4, 1);
    await result.getByRole('button', { name: 'Save result' }).click();

    const confirm = result.getByRole('button', { name: 'Yes, save this result' });
    const warning = result.getByRole('alert');
    await expect(warning).toContainText('Rudo Scorer is scoring this match on a phone.');
    await expect(warning).toContainText('does not change this result');
    await expectScores(on, fixture, 4, 1);
    await expect(result.getByRole('button')).toHaveCount(1);
    expect(await stored()).toEqual(['LIVE', undefined, undefined, 0, 'Rudo Scorer']);

    // Cancel leaves everything as it is, and the form empty again.
    await result.getByRole('link', { name: 'Cancel' }).click();
    await expect(warning).toHaveCount(0);
    await expect(scoreOf(on, fixture.home.name)).toHaveValue('');
    await typeScores(on, fixture, 4, 1);
    await result.getByRole('button', { name: 'Save result' }).click();
    await expect(warning).toContainText('Rudo Scorer');

    // Somebody else has taken over in the meantime: that was not agreed to.
    await scoreOnPhone(second, org, id, 'phone-2', [clock(1, 5)], ['clock']);
    await confirm.click();
    await expect(warning).toContainText('Farai Scorer is scoring');
    expect(await stored()).toEqual(['LIVE', undefined, undefined, 0, 'Farai Scorer']);

    await confirm.click();
    await expect(saved(on)).toBeVisible();
    await expect(warning).toHaveCount(0);
    await expectScores(on, fixture, 4, 1);
    expect(await stored()).toEqual(['COMPLETED', 4, 1, 0, undefined]);
    // Nobody is scoring now, and this is the result that the form shows: nothing to ask.
    await scoreOf(on, fixture.away.name).fill('2');
    await result.getByRole('button', { name: 'Save result' }).click();
    await expect.poll(stored).toEqual(['COMPLETED', 4, 2, 0, undefined]);
    await expect(warning).toHaveCount(0);
  });
});

test('a result that the phone made official during the warning is not replaced unseen', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('meanwhile');
  const { fixtures } = await league(owner.api, org.id, 'football', FOUR);
  await login(page, owner.email);
  await bothWays(page, browser, async (on, way) => {
    for (const [i, query] of ['', '?saved=1'].entries()) {
      const fixture = fixtures[2 * way + i]!;
      const { id } = fixture;
      const stored = storedOf(owner.api, org.id, id);
      await scoreOnPhone(owner, org, id, 'phone-1', [clock(2)]);
      await on.goto(`/en/orgs/${org.id}/fixtures/${id}${query}`);
      const result = form(on, 'Result');
      const warning = result.getByRole('alert');
      const confirm = result.getByRole('button', { name: 'Yes, save this result' });
      await typeScores(on, fixture, 3, 1);
      await result.getByRole('button', { name: 'Save result' }).click();
      await expect(warning).toContainText('is scoring this match');
      await scoreOnPhone(owner, org, id, 'phone-1', [
        { kind: 'finish' },
        { ...SIGNED, homeScore: 0, awayScore: 0 },
      ]);
      await confirm.click();
      await expect(warning).toContainText('The result has changed since you opened this page.');
      await expect(warning).not.toContainText('is scoring');
      await expect(warning.getByRole('listitem')).toHaveText([
        `${fixture.home.name} (home): Score 0`,
        `${fixture.away.name} (away): Score 0`,
      ]);
      await expect(saved(on)).toHaveCount(0);
      await expectScores(on, fixture, 3, 1);
      expect(await stored()).toEqual(['COMPLETED', 0, 0, 1, undefined]);
      await confirm.click();
      await expect(saved(on)).toBeVisible();
      await expectScores(on, fixture, 3, 1);
      expect(await stored()).toEqual(['COMPLETED', 3, 1, 0, undefined]);
    }
  });
});

test('typing over a result from the phone asks first, and says what goes with it', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('typed-over');
  const { fixtures } = await league(owner.api, org.id, 'football', FOUR);
  const { id: playerId } = await owner.api.players.create(org.id, {
    firstName: 'Tendai',
    lastName: 'Moyo',
    gender: 'MALE',
  });
  await login(page, owner.email);
  await bothWays(page, browser, async (on, way) => {
    const fixture = fixtures[way]!;
    const { id } = fixture;
    const stored = storedOf(owner.api, org.id, id);
    await owner.api.fixtures.setLineup(org.id, id, fixture.home.id, [
      { playerId, starter: true, position: 'FWD' },
    ]);
    await scoreOnPhone(owner, org, id, 'phone-1', [clock(2), { kind: 'finish' }]);
    await on.goto(`/en/orgs/${org.id}/fixtures/${id}`);
    const result = form(on, 'Result');
    const warning = result.getByRole('alert');
    const confirm = result.getByRole('button', { name: 'Yes, save this result' });
    const save = result.getByRole('button', { name: 'Save result' });

    // The person sees this result, but not what goes with it.
    await typeScores(on, fixture, 2, 0);
    await save.press('Enter');
    await expect(warning).toContainText('the player statistics of this match are removed');
    await expect(warning).not.toContainText('sign-offs');
    await expect(warning).not.toContainText('has changed');
    if (way === 0) await expect(warning).toBeFocused();
    await expectScores(on, fixture, 2, 0);

    // The referee signs before the answer.
    await scoreOnPhone(owner, org, id, 'phone-1', [{ ...SIGNED, homeScore: 0, awayScore: 0 }]);
    await confirm.press('Enter');
    await expect(warning).toContainText('The referee has signed this result.');
    await expect(warning).toContainText('the player statistics of this match are removed');
    if (way === 0) await expect(warning).toBeFocused();
    expect(await stored()).toEqual(['COMPLETED', 0, 0, 1, undefined]);
    await confirm.click();
    await expect(saved(on)).toBeVisible();
    expect(await stored()).toEqual(['COMPLETED', 2, 0, 0, undefined]);

    // The other form that asks.
    await on.getByRole('button', { name: 'Clear result' }).press('Enter');
    const clearing = on.getByRole('alert').filter({ hasText: 'This removes the official result' });
    await expect(clearing).toBeVisible();
    if (way === 0) await expect(clearing).toBeFocused();
  });
});

test('a first save does not replace a result that came after the form was opened', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('unseen');
  const { fixtures } = await league(owner.api, org.id, 'rugby', FOUR);
  await login(page, owner.email);
  await bothWays(page, browser, async (on, way) => {
    const fixture = fixtures[way]!;
    const { id, home, away } = fixture;
    const stored = storedOf(owner.api, org.id, id);
    const result = form(on, 'Result');
    const warning = result.getByRole('alert');
    const save = result.getByRole('button', { name: 'Save result' });
    const confirm = result.getByRole('button', { name: 'Yes, save this result' });
    const tries = (n: number) =>
      result.getByRole('group', { name: home.name }).getByLabel('Tries').fill(String(n));
    await scoreOnPhone(owner, org, id, 'phone-1', [clock(2)]);
    await on.goto(`/en/orgs/${org.id}/fixtures/${id}`);
    await scoreOnPhone(owner, org, id, 'phone-1', [
      { kind: 'finish' },
      { ...SIGNED, homeScore: 0, awayScore: 0 },
    ]);
    await typeScores(on, fixture, 5, 0);
    await tries(1);
    await result.getByRole('group', { name: away.name }).getByLabel('Tries').fill('0');
    await save.click();
    await expect(warning).toContainText('The result has changed since you opened this page.');
    expect(await stored()).toEqual(['COMPLETED', 0, 0, 1, undefined]);

    // Another admin corrects it before the answer: only the tries differ from what was shown.
    await owner.api.fixtures.setResult(org.id, id, {
      home: { score: 0, tries: 2 },
      away: { score: 0, tries: 0 },
    });
    await confirm.click();
    await expect(warning.getByRole('listitem')).toHaveText([
      `${home.name} (home): Score 0, Tries 2`,
      `${away.name} (away): Score 0, Tries 0`,
    ]);
    expect(await stored()).toEqual(['COMPLETED', 0, 0, 0, undefined]);
    await confirm.click();
    await expect(saved(on)).toBeVisible();
    expect(await stored()).toEqual(['COMPLETED', 5, 0, 0, undefined]);

    // The same when the result is gone.
    await owner.api.fixtures.clearResult(org.id, id);
    await tries(2);
    await save.click();
    await expect(warning).toContainText('The result was removed since you opened this page.');
    expect(await stored()).toEqual(['SCHEDULED', undefined, undefined, 0, undefined]);
  });
});

test('abandoning a match that a phone is scoring asks first, also from an old page', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('abandon');
  const first = await memberViaApi(owner, org, 'Rudo Scorer', 'SCORER');
  const second = await memberViaApi(owner, org, 'Farai Scorer', 'SCORER');
  const { fixtures } = await league(owner.api, org.id, 'football', FOUR);
  await login(page, owner.email);
  await bothWays(page, browser, async (on, way) => {
    const { id } = fixtures[way]!;
    const stored = storedOf(owner.api, org.id, id);
    await on.goto(`/en/orgs/${org.id}/fixtures/${id}`);
    await expect(on.getByText('Scheduled', { exact: true })).toBeVisible();
    await scoreOnPhone(first, org, id, 'phone-1', [clock(1)]);
    const warning = on.getByRole('main').getByRole('alert');
    const confirm = on.getByRole('button', { name: 'Yes, abandon the match' });
    await on.getByRole('button', { name: 'Abandon match' }).click();
    await expect(warning).toContainText('Rudo Scorer is scoring this match on a phone.');
    await expect(warning).toContainText('it ends without a result');
    expect(await stored()).toEqual(['LIVE', undefined, undefined, 0, 'Rudo Scorer']);

    await on.getByRole('link', { name: 'Cancel' }).click();
    await expect(warning).toHaveCount(0);
    await on.getByRole('button', { name: 'Abandon match' }).click();
    await expect(warning).toContainText('Rudo Scorer');
    await scoreOnPhone(second, org, id, 'phone-2', [clock(1, 5)], ['clock']);
    await confirm.click();
    await expect(warning).toContainText('Farai Scorer is scoring');
    expect(await stored()).toEqual(['LIVE', undefined, undefined, 0, 'Farai Scorer']);
    await confirm.click();
    await expect(on.getByText('Abandoned', { exact: true })).toBeVisible();
    expect(await stored()).toEqual(['ABANDONED', undefined, undefined, 0, undefined]);
  });
});

test('clearing a result always asks, and never removes one that was not shown', async ({
  page,
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('clear');
  const scorer = await memberViaApi(owner, org, 'Rudo Scorer', 'SCORER');
  const { fixtures } = await league(owner.api, org.id, 'football', FOUR);
  await login(page, owner.email);
  await bothWays(page, browser, async (on, way) => {
    const fixture = fixtures[way]!;
    const { id, home, away } = fixture;
    const stored = storedOf(owner.api, org.id, id);
    await scoreOnPhone(scorer, org, id, 'phone-1', [
      clock(2),
      { kind: 'finish' },
      { ...SIGNED, homeScore: 0, awayScore: 0 },
    ]);
    await on.goto(`/en/orgs/${org.id}/fixtures/${id}`);
    const warning = on.getByRole('main').getByRole('alert');
    const clear = on.getByRole('button', { name: 'Clear result' });
    const confirm = on.getByRole('button', { name: 'Yes, clear the result' });
    await clear.click();
    await expect(warning).toContainText('Sign-offs are removed too.');
    await expect(warning.getByRole('listitem')).toHaveText([
      `${home.name} (home): Score 0`,
      `${away.name} (away): Score 0`,
    ]);
    await expect(warning).not.toContainText('is scoring');
    expect(await stored()).toEqual(['COMPLETED', 0, 0, 1, undefined]);
    await on.getByRole('link', { name: 'Cancel' }).click();
    await expect(warning).toHaveCount(0);

    // Another admin corrects the result, and the phone takes the clock again.
    await clear.click();
    await expect(warning).toBeVisible();
    await owner.api.fixtures.setResult(org.id, id, { home: { score: 2 }, away: { score: 0 } });
    await confirm.click();
    await expect(warning).toContainText('The result has changed since you opened this page.');
    await expect(warning).toContainText(`${home.name} (home): Score 2`);
    expect(await stored()).toEqual(['COMPLETED', 2, 0, 0, undefined]);
    const player = await owner.api.players.create(org.id, {
      firstName: 'Tendai',
      lastName: 'Moyo',
      gender: 'MALE',
    });
    await scoreOnPhone(
      scorer,
      org,
      id,
      'phone-1',
      [
        {
          kind: 'event',
          type: 'goal',
          teamId: home.id,
          playerId: player.id,
          period: 1,
          clockMs: 0,
        },
      ],
      ['clock'],
    );
    await confirm.click();
    await expect(warning).toContainText('Rudo Scorer is scoring this match on a phone.');
    expect(await stored()).toEqual(['COMPLETED', 2, 0, 0, 'Rudo Scorer']);
    await confirm.click();
    await expect(clear).toHaveCount(0);
    await expect(confirm).toHaveCount(0);
    await expect(scoreOf(on, home.name)).toHaveValue('');
    expect(await stored()).toEqual(['SCHEDULED', undefined, undefined, 0, undefined]);
  });
});

test('unknown or foreign fixtures, divisions and seasons are not found', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('mine');
  const other = await leagueWithOwner('theirs');
  const theirs = await league(other.owner.api, other.org.id, 'football', ['Zed FC', 'Yak FC']);
  await login(page, owner.email);
  const base = `/en/orgs/${org.id}`;
  for (const path of [
    `${base}/fixtures/missing`,
    `${base}/fixtures/${theirs.fixtures[0]!.id}`,
    `${base}/divisions/missing/standings`,
    `${base}/divisions/${theirs.division.id}/standings`,
    `${base}/seasons/missing/table`,
    `${base}/seasons/${theirs.season.id}/table`,
  ]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' }), path).toBeVisible();
  }
});
