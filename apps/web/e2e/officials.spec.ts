import { expect, test, type Page } from '@playwright/test';
import { client, clock, leagueWithOwner, login, scoreOnPhone, uniqueEmail } from './helpers';
import { twoTeams } from './two-teams';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Organisation' });
const signatures = (page: Page) => page.getByRole('region', { name: 'Signatures' });
const appointed = (page: Page) => page.getByRole('region', { name: 'Officials' });
const PHONE = '+263 77 000 0000';

test('an admin adds, changes, archives and brings back an official', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('officials', 'register');
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}`);
  await nav(page).getByRole('link', { name: 'Officials' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/officials`);
  await expect(page.getByText('No officials yet.')).toBeVisible();

  const add = page.getByRole('form', { name: 'New official' });
  await add.getByLabel('Full name').fill('T. Moyo');
  await add.getByLabel('Email').fill('no address');
  await add.getByRole('button', { name: 'Add official' }).click();
  await expect(add.getByRole('alert')).toBeVisible();
  await expect(add.getByLabel('Full name')).toHaveValue('T. Moyo');
  const email = uniqueEmail('officials', 'referee');
  await add.getByLabel('Email').fill(email);
  await add.getByLabel('Phone').fill(PHONE);
  await add.getByRole('button', { name: 'Add official' }).click();
  const list = page.getByRole('list', { name: 'Officials', exact: true });
  await expect(list).toContainText('T. Moyo');
  await expect(list.getByRole('link', { name: PHONE })).toBeVisible();
  await expect(list.getByRole('link', { name: email })).toBeVisible();
  await expect(add.getByLabel('Full name')).toHaveValue('');

  await list.getByRole('link', { name: 'Edit T. Moyo' }).click();
  const edit = page.getByRole('form', { name: 'Edit official' });
  await edit.getByLabel('Full name').fill('Tatenda Moyo');
  await edit.getByLabel('Phone').fill('');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(list).toContainText('Tatenda Moyo');
  await expect(list).not.toContainText(PHONE);
  await expect(list).toContainText(email);

  await list.getByRole('button', { name: 'Archive Tatenda Moyo' }).click();
  const archived = page.getByRole('list', { name: 'Archived officials' });
  await expect(archived).toContainText('Tatenda Moyo');
  await expect(page.getByText('No officials yet.')).toHaveCount(0);
  await archived.getByRole('button', { name: 'Bring back Tatenda Moyo' }).click();
  await expect(list).toContainText('Tatenda Moyo');
  await expect(archived).toHaveCount(0);
});

test('a competition says whether the referee must sign, also later', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('officials', 'setting');
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/competitions/new`);
  const box = page.getByRole('checkbox', { name: 'The referee must sign' });
  await expect(box).not.toBeChecked();
  await expect(box).toHaveAccessibleDescription(/provisional until the referee has signed/);
  await page.getByLabel('Name').fill('Cup');
  await page.getByLabel('Sport').selectOption('football');
  await box.check();
  await page.getByRole('button', { name: 'Create competition' }).click();
  await expect(page.getByRole('heading', { name: 'Cup' })).toBeVisible();
  const settings = page.getByRole('form', { name: 'Signatures' });
  await expect(box).toBeChecked();
  await box.uncheck();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings.getByRole('status')).toBeVisible();
  await expect(box).not.toBeChecked();
  const [competition] = await owner.api.competitions.list(org.id);
  expect(competition).toMatchObject({ refereeMustSign: false });
  await page.reload();
  await expect(box).not.toBeChecked();
});

test('appointments, who signed as the referee, and what is lost with that', async ({ page }) => {
  const match = await twoTeams('officials');
  const { api } = match.owner;
  const { org, fixture } = match;
  await api.competitions.update(org.id, match.competition.id, { refereeMustSign: true });
  const moyo = await api.officials.create(org.id, { fullName: 'T. Moyo', phone: PHONE });
  await api.officials.create(org.id, { fullName: 'S. Dube' });
  await login(page, match.owner.email);
  await page.goto(match.page);
  const form = appointed(page).getByRole('form', { name: 'Officials' });
  await form.getByRole('combobox', { name: 'Referee', exact: true }).selectOption('T. Moyo');
  await form
    .getByRole('combobox', { name: 'Assistant referee 1', exact: true })
    .selectOption('T. Moyo');
  await form.getByRole('button', { name: 'Save officials' }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  expect(await api.officials.ofFixture(org.id, fixture.id)).toEqual([]);
  await form
    .getByRole('combobox', { name: 'Assistant referee 1', exact: true })
    .selectOption('S. Dube');
  await form.getByRole('button', { name: 'Save officials' }).click();
  await expect(form.getByRole('status')).toBeVisible();
  expect(await api.officials.ofFixture(org.id, fixture.id)).toMatchObject([
    { role: 'REFEREE', name: 'T. Moyo' },
    { role: 'ASSISTANT_1', name: 'S. Dube' },
  ]);

  // Archived later: stays on this match, also when something else about it is saved.
  await api.officials.update(org.id, moyo.id, { archived: true });
  await page.reload();
  await expect(form.getByRole('combobox', { name: 'Referee', exact: true })).toHaveValue(moyo.id);
  await form
    .getByRole('combobox', { name: 'Assistant referee 1', exact: true })
    .selectOption('Nobody');
  await form.getByRole('button', { name: 'Save officials' }).click();
  await expect(form.getByRole('status')).toBeVisible();
  expect(await api.officials.ofFixture(org.id, fixture.id)).toMatchObject([{ name: 'T. Moyo' }]);

  await match.awayGoal();
  await match.send('away', [{ kind: 'done', side: 'away' }]);
  await match.send('home', [{ kind: 'done', side: 'home' }]);
  await match.send('home', [{ kind: 'finish' }]);
  await page.goto(`/en/orgs/${org.id}/waiting`);
  await expect(page.getByText('The referee has not signed')).toBeVisible();
  await page.goto(match.page);
  await expect(signatures(page)).toContainText('The referee has not signed');

  const { recordHash } = await match.state();
  await match.home.api.scoring.refereeSign(org.id, fixture.id, {
    name: 'R. Zhou',
    recordHash: recordHash ?? '',
  });
  await page.reload();
  const who = `Referee: R. Zhou, typed on ${fixture.home.name}'s phone`;
  await expect(signatures(page)).toContainText(who);
  await expect(signatures(page)).toContainText('T. Moyo was appointed.');
  await expect(signatures(page)).not.toContainText('The referee has not signed');

  const result = page.getByRole('form', { name: 'Result' });
  await result.getByLabel('Score').first().fill('3');
  await result.getByRole('button', { name: 'Save result' }).click();
  await expect(result.getByRole('alert')).toContainText(
    'The referee has signed this result. That signature is removed.',
  );
  expect(await result.innerHTML()).not.toContain('Zhou');

  // A team's scorer reads the names, and nothing else of an official.
  await page.context().clearCookies();
  await login(page, match.away.email);
  await page.goto(match.page);
  await expect(appointed(page)).toContainText('Referee: T. Moyo');
  await expect(signatures(page)).toContainText(who);
  await expect(form).toHaveCount(0);
  expect(await page.content()).not.toContain(PHONE);
  await expect(nav(page).getByRole('link', { name: 'Officials' })).toHaveCount(0);
  await page.goto(`/en/orgs/${org.id}/officials`);
  await expect(page).toHaveURL(`/en/orgs/${org.id}`);
});

test('a match on one phone waits for the referee, or for an admin', async ({ page }) => {
  const match = await twoTeams('onephone');
  const { api, email } = match.owner;
  const { org, fixture } = match;
  // Another match than the two teams': one that the admin scores alone.
  const second = await api.teams.create(org.id, {
    name: 'Highlanders',
    sport: 'football',
    gender: 'MEN',
  });
  const competition = await api.competitions.create(org.id, {
    name: 'Shield',
    sport: 'football',
    refereeMustSign: true,
  });
  const season = await api.competitions.createSeason(org.id, competition.id, {
    ...{ name: '2027', startsOn: '2027-03-01', endsOn: '2027-11-30' },
  });
  const division = await api.competitions.createDivision(org.id, season.id, { name: 'Main' });
  await api.competitions.setEntries(org.id, division.id, [fixture.home.id, second.id]);
  await api.fixtures.generate(org.id, division.id, {
    ...{ doubleRound: false, firstRoundDate: '2027-03-06', daysBetweenRounds: 7 },
    ...{ kickoffTime: '15:00', useHomeVenues: false },
  });
  const [alone] = (await api.fixtures.list(org.id, division.id, { limit: 10 })).items;
  const teamId = alone!.home.id;
  const { id: playerId } = await api.players.create(org.id, {
    ...{ firstName: 'Tendai', lastName: 'Moyo', gender: 'MALE' },
  });
  await api.fixtures.setLineup(org.id, alone!.id, teamId, [
    { playerId, starter: true, position: 'FWD' },
  ]);
  await scoreOnPhone(match.owner, org, alone!.id, 'phone-admin', [
    clock(1, 20),
    { kind: 'finish' },
  ]);
  await login(page, email);
  // A goal after the end changes the score, and not yet the result.
  const goal = { kind: 'event' as const, type: 'goal', period: 1, clockMs: 60_000 };
  await scoreOnPhone(match.owner, org, alone!.id, 'phone-admin', [{ ...goal, teamId, playerId }]);
  await page.goto(`/en/orgs/${org.id}/fixtures/${alone!.id}`);
  const early = page.getByRole('region', { name: 'Sign-offs' });
  await expect(early).toContainText('finish the match on the phone again');
  await expect(early.getByRole('button', { name: 'Confirm this result' })).toHaveCount(0);
  await scoreOnPhone(match.owner, org, alone!.id, 'phone-admin', [{ kind: 'finish' }]);
  await page.goto(`/en/orgs/${org.id}/waiting`);
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Highlanders' });
  await expect(row.first()).toContainText('The referee has not signed');
  await expect(row.first()).not.toContainText('has not said that everything is entered');
  await row.first().getByRole('link').click();
  const signOffs = page.getByRole('region', { name: 'Sign-offs' });
  await expect(signOffs).toContainText('provisional until the referee has signed it');
  await expect(signOffs).toContainText('If the referee does not sign');
  await signOffs.getByLabel('Reason').fill('No referee came');
  await signOffs.getByRole('button', { name: 'Confirm this result' }).click();
  await expect(signOffs).toContainText('The league has confirmed this result');
  await expect(signOffs).toContainText('Reason: No referee came');
  // Nobody without an account reads any of it.
  await expect(client().officials.ofFixture(org.id, alone!.id)).rejects.toThrow();
});
