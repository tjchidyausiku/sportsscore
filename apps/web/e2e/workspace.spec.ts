import { expect, test, type Page } from '@playwright/test';
import { ApiError, createApiClient, type ApiClient, type Org } from '@ss/sdk';
import { inviteAndReadLink } from './helpers';
import { API_URL } from './servers.cjs';

const PASSWORD = 'correct-horse-battery';
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let n = 0;
const uniqueEmail = (tag: string) => `e2e-ws-${tag}-${run}-${++n}@example.com`;

function client(token: string | null = null): ApiClient {
  return createApiClient({ baseUrl: API_URL, getAccessToken: () => token });
}

async function registerViaApi(tag: string) {
  const email = uniqueEmail(tag);
  const result = await client().auth.register({ displayName: tag, email, password: PASSWORD });
  return { email, api: client(result.accessToken) };
}

/** An owner with a league, created through the API. */
async function leagueWithOwner(tag: string): Promise<{
  owner: { email: string; api: ApiClient };
  org: Org;
}> {
  const owner = await registerViaApi(`${tag}-owner`);
  const org = await owner.api.orgs.create({
    type: 'LEAGUE',
    name: `WS ${tag} ${run}`,
    slug: `ws-${tag}-${run}-${++n}`,
    countryCode: 'ZW',
  });
  return { owner, org };
}

async function login(page: Page, email: string) {
  await page.goto('/en/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Organisation' });
const form = (page: Page, name: string) => page.getByRole('form', { name });
const teamRow = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Teams' }).getByRole('listitem').filter({ hasText: name });

test('an admin builds a workspace: venue, teams, player, search; a scorer sees it read-only', async ({
  page,
  browser,
}) => {
  const email = uniqueEmail('journey');
  const orgName = `Workspace League ${run}`;
  const slug = `workspace-${run}`;

  await page.goto('/en/register');
  await page.getByLabel('Name', { exact: true }).fill('Workspace Admin');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  await page.getByRole('link', { name: 'Create organisation' }).first().click();
  await page.getByLabel('Type').selectOption('LEAGUE');
  await page.getByLabel('Name', { exact: true }).fill(orgName);
  await page.getByLabel('Slug').fill(slug);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  // Open the workspace from the dashboard.
  await page.getByRole('link', { name: orgName }).click();
  await expect(page).toHaveURL(/\/en\/orgs\/[^/]+$/);
  const orgUrl = page.url();
  const orgId = orgUrl.split('/').pop()!;
  await expect(page.getByRole('heading', { name: orgName, level: 1 })).toBeVisible();
  await expect(nav(page).getByRole('link')).toHaveText(['Overview', 'Teams', 'Players', 'Venues']);

  // Venue.
  await nav(page).getByRole('link', { name: 'Venues' }).click();
  await form(page, 'New venue').getByLabel('Name', { exact: true }).fill('Rufaro Stadium');
  await form(page, 'New venue').getByLabel('Capacity').fill('35000');
  await form(page, 'New venue').getByRole('button', { name: 'Create venue' }).click();
  const venues = page.getByRole('list', { name: 'Venues' });
  await expect(venues.getByText('Rufaro Stadium')).toBeVisible();
  await expect(venues.getByText('Capacity 35,000')).toBeVisible();

  // Teams.
  await nav(page).getByRole('link', { name: 'Teams' }).click();
  await page.getByRole('link', { name: 'New team' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Dynamos FC');
  await page.getByLabel('Short name').fill('DYN');
  await page.getByLabel('Sport').selectOption('football');
  await page.getByLabel('Gender').selectOption('MEN');
  await page.getByLabel('Home venue').selectOption({ label: 'Rufaro Stadium' });
  await page.getByRole('button', { name: 'Create team' }).click();
  await expect(page).toHaveURL(`${orgUrl}/teams`);

  await page.getByRole('link', { name: 'New team' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Highlanders FC');
  await page.getByLabel('Sport').selectOption('football');
  await page.getByRole('button', { name: 'Create team' }).click();
  await expect(page).toHaveURL(`${orgUrl}/teams`);

  await expect(teamRow(page, 'Dynamos FC')).toContainText('Football');
  await expect(teamRow(page, 'Dynamos FC')).toContainText('Rufaro Stadium');
  await expect(teamRow(page, 'Highlanders FC')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Teams' }).getByRole('listitem')).toHaveCount(2);

  // Player, then search.
  await nav(page).getByRole('link', { name: 'Players' }).click();
  await page.getByRole('link', { name: 'New player' }).click();
  await page.getByLabel('First name').fill('Rudo');
  await page.getByLabel('Last name').fill('Motsi');
  await page.getByLabel('Gender').selectOption('FEMALE');
  await page.getByLabel('Date of birth').fill('2001-04-09');
  await page.getByRole('button', { name: 'Create player' }).click();
  await expect(page).toHaveURL(`${orgUrl}/players`);
  const players = page.getByRole('list', { name: 'Players' });
  await expect(players.getByText('Rudo Motsi')).toBeVisible();

  await page.getByRole('searchbox', { name: 'Search players' }).fill('mots');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(/players\?q=mots$/);
  await expect(players.getByText('Rudo Motsi')).toBeVisible();

  await page.getByRole('searchbox', { name: 'Search players' }).fill('zzz');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(players.getByText('Rudo Motsi')).toHaveCount(0);
  await expect(page.getByText('No players match your search.')).toBeVisible();

  // A SCORER invited into the org sees the data but none of the admin controls.
  const owner = await client().auth.login({ email, password: PASSWORD });
  const scorer = await registerViaApi('scorer');
  const link = await inviteAndReadLink(client(owner.accessToken), orgId, scorer.email, 'SCORER');
  const ctx = await browser.newContext({ baseURL: 'http://localhost:3100' });
  try {
    const sp = await ctx.newPage();
    await sp.goto(link);
    await sp.getByLabel('Email').fill(scorer.email);
    await sp.getByLabel('Password').fill(PASSWORD);
    await sp.getByRole('button', { name: 'Log in' }).click();
    await sp.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(sp).toHaveURL(/\/en\/dashboard$/);
    await sp.getByRole('link', { name: orgName }).click();

    await nav(sp).getByRole('link', { name: 'Teams' }).click();
    await expect(teamRow(sp, 'Dynamos FC')).toBeVisible();
    await expect(teamRow(sp, 'Highlanders FC')).toBeVisible();
    await expect(sp.getByRole('link', { name: 'New team' })).toHaveCount(0);

    await nav(sp).getByRole('link', { name: 'Players' }).click();
    await expect(sp.getByRole('link', { name: 'New player' })).toHaveCount(0);
    await sp.getByRole('link', { name: 'Rudo Motsi' }).click();
    await expect(sp.getByRole('heading', { name: 'Rudo Motsi' })).toBeVisible();
    await expect(sp.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await expect(sp.getByRole('button', { name: 'Archive player' })).toHaveCount(0);

    await nav(sp).getByRole('link', { name: 'Venues' }).click();
    await expect(sp.getByText('Rufaro Stadium')).toBeVisible();
    await expect(sp.getByRole('form', { name: 'New venue' })).toHaveCount(0);
    await expect(sp.getByRole('button', { name: 'Delete venue' })).toHaveCount(0);

    // Typing the admin URL does not help: it goes back to the list (and the API would refuse).
    await sp.goto(`${orgUrl}/teams/new`);
    await expect(sp).toHaveURL(`${orgUrl}/teams`);
  } finally {
    await ctx.close();
  }
});

test('Competitions is shown in the nav but is not a link until its pages exist', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('nav');
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}`);
  const item = nav(page).getByText('Competitions');
  await expect(item).toBeVisible();
  await expect(nav(page).getByRole('link', { name: /Competitions/ })).toHaveCount(0);
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await expect(nav(page).getByText('Coming soon')).toBeVisible();
});

test('unknown or foreign orgs, teams and players render not-found', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('nf');
  const other = await leagueWithOwner('nf-other');
  await login(page, owner.email);

  for (const path of [
    `/en/orgs/nope`,
    `/en/orgs/${other.org.id}`,
    `/en/orgs/${other.org.id}/teams`,
    `/en/orgs/${other.org.id}/players/x`,
    `/en/orgs/${org.id}/teams/missing`,
    `/en/orgs/${org.id}/teams/${'a'.repeat(30)}`,
    `/en/orgs/${org.id}/players/missing`,
    `/en/orgs/${org.id}/players/..%2Fx`,
  ]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' }), path).toBeVisible();
  }

  // A team of another org is not reachable through this org either.
  const team = await other.owner.api.teams.create(other.org.id, {
    name: 'Foreign FC',
    sport: 'football',
    gender: 'MEN',
  });
  const res = await page.goto(`/en/orgs/${org.id}/teams/${team.id}`);
  expect(res?.status()).toBe(404);
});

test('editing a team: sport is read-only, errors are translated and keep the input, archive hides it', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('edit');
  const a = await owner.api.teams.create(org.id, {
    name: 'Alpha FC',
    sport: 'football',
    gender: 'MEN',
  });
  await owner.api.teams.create(org.id, { name: 'Bravo FC', sport: 'football', gender: 'MEN' });
  await login(page, owner.email);

  await page.goto(`/en/orgs/${org.id}/teams`);
  await teamRow(page, 'Alpha FC').getByRole('link', { name: 'Alpha FC' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/teams/${a.id}`);
  const edit = form(page, 'Edit team');
  await expect(edit.getByLabel('Sport')).toBeDisabled();
  await expect(edit.getByLabel('Sport')).toHaveValue('Football');
  await expect(edit.getByLabel('Age group')).toHaveValue('');

  // Renaming onto an existing team: the API's 409 shows translated, the typed values stay.
  await edit.getByLabel('Name', { exact: true }).fill('Bravo FC');
  await edit.getByLabel('Short name').fill('BRV');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit.getByRole('alert')).toHaveText(
    'A team with the same name, sport, gender and age group already exists',
  );
  await expect(edit.getByLabel('Name', { exact: true })).toHaveValue('Bravo FC');
  await expect(edit.getByLabel('Short name')).toHaveValue('BRV');

  await edit.getByLabel('Name', { exact: true }).fill('Alpha United');
  await edit.getByLabel('Age group').fill('U19');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/teams`);
  await expect(teamRow(page, 'Alpha United')).toContainText('U19');

  // Archive: gone from the list, back with "Show archived".
  await teamRow(page, 'Alpha United').getByRole('link', { name: 'Alpha United' }).click();
  await page.getByRole('button', { name: 'Archive team' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/teams`);
  await expect(teamRow(page, 'Alpha United')).toHaveCount(0);
  await page.getByRole('link', { name: 'Show archived' }).click();
  await expect(teamRow(page, 'Alpha United')).toContainText('Archived');
});

test('a venue in use cannot be deleted; an unused one can', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('venue');
  const used = await owner.api.venues.create(org.id, { name: 'Used Park' });
  await owner.api.venues.create(org.id, { name: 'Spare Park' });
  await owner.api.teams.create(org.id, {
    name: 'Park FC',
    sport: 'football',
    gender: 'MEN',
    homeVenueId: used.id,
  });
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/venues`);

  const row = (name: string) =>
    page.getByRole('list', { name: 'Venues' }).getByRole('listitem').filter({ hasText: name });
  await row('Used Park').getByRole('button', { name: 'Delete venue' }).click();
  await expect(row('Used Park').getByRole('alert')).toHaveText(
    "This venue is used by a team or fixture and can't be deleted",
  );
  await row('Spare Park').getByRole('button', { name: 'Delete venue' }).click();
  await expect(row('Spare Park')).toHaveCount(0);

  // Editing in place.
  await row('Used Park').getByRole('link', { name: 'Edit' }).click();
  const edit = row('Used Park').getByRole('form', { name: 'Edit venue' });
  await edit.getByLabel('Name', { exact: true }).fill('Used Park Ground');
  await edit.getByLabel('Address').fill('1 Main Road');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(row('Used Park Ground')).toContainText('1 Main Road');
  // Latitude without longitude is refused with the translated key.
  await row('Used Park Ground').getByRole('link', { name: 'Edit' }).click();
  await edit.getByLabel('Latitude').fill('-17.8');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit.getByRole('alert')).toHaveText(
    'Latitude and longitude must be given together, within range',
  );
});

test('a date of birth the viewer is not allowed to see is not shown or asked for', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('dob');
  const player = await owner.api.players.create(org.id, {
    firstName: 'Tendai',
    lastName: 'Child',
    gender: 'MALE',
    dateOfBirth: '2012-05-01',
  });
  // A FAN has no lineup role: the API returns dateOfBirth null whatever is stored.
  const fan = await registerViaApi('fan');
  const link = await inviteAndReadLink(owner.api, org.id, fan.email, 'FAN');
  await login(page, fan.email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  expect((await fan.api.players.get(org.id, player.id)).dateOfBirth).toBeNull();
  await page.goto(`/en/orgs/${org.id}/players/${player.id}`);
  await expect(page.getByRole('heading', { name: 'Tendai Child' })).toBeVisible();
  await expect(page.getByText(/date of birth/i)).toHaveCount(0);
  await expect(page.getByText('2012')).toHaveCount(0);

  // An admin sees it; the field is optional and says who can see it.
  await page.context().clearCookies();
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/players/${player.id}`);
  await expect(page.getByLabel('Date of birth')).toHaveValue('2012-05-01');
  await expect(
    page.getByText('Optional. Only people who manage lineups can see it.'),
  ).toBeVisible();
});

test('errors from the API reach the form as translated keys', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('err');
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/players/new`);
  await page.getByLabel('First name').fill('Future');
  await page.getByLabel('Last name').fill('Player');
  await page.getByLabel('Date of birth').fill('2999-01-01');
  await page.getByRole('button', { name: 'Create player' }).click();
  await expect(form(page, 'New player').getByRole('alert')).toHaveText(
    'Date of birth must be a real date (YYYY-MM-DD) that is not in the future',
  );
  await expect(page.getByLabel('First name')).toHaveValue('Future');

  // The raw API error surfaces as a status, never as free text.
  const err = await owner.api.players.get(org.id, 'missing').catch((e: unknown) => e as ApiError);
  expect(err).toMatchObject({ status: 404, message: 'players.notFound' });
});

test('the player list pages with the API cursor, kept opaque in the URL', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('paging');
  const names = Array.from({ length: 52 }, (_, i) => `P${String(i).padStart(2, '0')}`);
  for (let i = 0; i < names.length; i += 13) {
    await Promise.all(
      names
        .slice(i, i + 13)
        .map((lastName) =>
          owner.api.players.create(org.id, { firstName: 'Page', lastName, gender: 'OTHER' }),
        ),
    );
  }
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/players`);

  const items = page.getByRole('list', { name: 'Players' }).getByRole('listitem');
  await expect(items).toHaveCount(50);
  await expect(items.first()).toContainText('Page P00');
  await page.getByRole('link', { name: 'Next page' }).click();
  await expect(page).toHaveURL(/players\?cursor=/);
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText('Page P50');
  await expect(page.getByRole('link', { name: 'Next page' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to the first page' }).click();
  await expect(items).toHaveCount(50);
});
