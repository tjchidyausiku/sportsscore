import { expect, test, type Page } from '@playwright/test';
import {
  leagueWithOwner,
  login,
  memberViaApi,
  readInviteLink,
  registerViaApi,
  uniqueEmail,
} from './helpers';
import { WEB_URL } from './servers.cjs';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Organisation' });
const inviteForm = (page: Page) => page.getByRole('form', { name: 'Invite someone' });
const person = (page: Page, email: string) =>
  page.getByRole('list', { name: 'People' }).getByRole('listitem').filter({ hasText: email });

async function leagueWithTeams(tag: string) {
  const { owner, org } = await leagueWithOwner('pp', tag);
  const newTeam = (name: string) =>
    owner.api.teams.create(org.id, { name, sport: 'football', gender: 'MEN' });
  const [home, away] = [await newTeam('Home FC'), await newTeam('Away FC')];
  return { owner, org, home, away, url: `/en/orgs/${org.id}/people` };
}

test('invite a team scorer for one team, see the link on the People page, remove it', async ({
  page,
}) => {
  const { owner, org, home, url } = await leagueWithTeams('journey');
  const scorer = await registerViaApi('pp', 'sipho');

  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}`);
  await nav(page).getByRole('link', { name: 'People' }).click();
  await expect(page).toHaveURL(url);
  // The only owner cannot lose the role, so nothing offers to remove it.
  await expect(person(page, owner.email)).toContainText('Owner');
  await expect(person(page, owner.email).getByRole('button')).toHaveCount(0);

  const invite = inviteForm(page);
  await invite.getByLabel('Email').fill('nobody');
  await invite.getByRole('checkbox', { name: 'Away FC' }).check();
  await invite.getByRole('button', { name: 'Send invitation' }).click();
  await expect(invite.getByRole('alert')).toHaveText('Please check the form and try again.');
  await expect(invite.getByLabel('Email')).toHaveValue('nobody');
  await expect(invite.getByRole('checkbox', { name: 'Away FC' })).toBeChecked();
  await invite.getByRole('checkbox', { name: 'Away FC' }).uncheck();
  await invite.getByLabel('Email').fill(scorer.email);
  await invite.getByLabel('Role').selectOption({ label: 'Team scorer' });
  await invite.getByRole('checkbox', { name: 'Home FC' }).check();
  await invite.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByRole('status')).toHaveText('Invitation sent');
  // The form starts afresh.
  await expect(invite.getByRole('alert')).toHaveCount(0);
  await expect(invite.getByLabel('Email')).toHaveValue('');
  await expect(invite.getByRole('checkbox', { name: 'Away FC' })).not.toBeChecked();
  await expect(person(page, scorer.email)).toHaveCount(0);
  await scorer.api.orgs.acceptInvite((await readInviteLink(scorer.email)).split('/').at(-1)!);

  await page.goto(url);
  const row = person(page, scorer.email);
  await expect(row).toContainText('sipho');
  await expect(row).toContainText('Team scorer');
  await expect(row).toContainText('Home FC');
  await expect(row).not.toContainText('Away FC');
  const teamsOf = async () => (await scorer.api.orgs.list()).find((o) => o.id === org.id)?.teamIds;
  expect(await teamsOf()).toEqual([home.id]);

  await row.getByRole('link', { name: 'Edit teams of sipho' }).click();
  const teams = page.getByRole('form', { name: 'Teams of sipho' });
  await expect(teams.getByRole('checkbox', { name: 'Away FC' })).not.toBeChecked();
  await expect(teams).toContainText('may still know an open match code');
  await teams.getByRole('checkbox', { name: 'Home FC' }).uncheck();
  await teams.getByRole('button', { name: 'Save teams' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(row).toContainText('Not linked to a team yet');
  expect(await teamsOf()).toEqual([]);

  // With the only role goes the membership.
  const remove = row.getByRole('button', { name: 'Remove role Team scorer from sipho' });
  await remove.click();
  await expect(row.getByRole('alert')).toBeFocused();
  await expect(row.getByRole('alert')).toContainText('Remove the role Team scorer from sipho?');
  await expect(row.getByRole('alert')).toContainText(
    'They may still know an open match code. You can replace it on the page of the match.',
  );
  await row.getByRole('link', { name: 'Cancel' }).click();
  await expect(row.getByRole('alert')).toHaveCount(0);
  expect((await scorer.api.orgs.list()).length).toBe(1);
  await remove.click();
  await row.getByRole('button', { name: 'Yes, remove it' }).click();
  await expect(row).toHaveCount(0);
  expect(await scorer.api.orgs.list()).toEqual([]);
});

test('the People page works without JavaScript, and a refused invitation keeps what was typed', async ({
  page,
  browser,
}) => {
  const { owner, org, away, url } = await leagueWithTeams('plain');
  const manager = await memberViaApi(owner, org, 'Mary Manager', 'TEAM_MANAGER');
  await login(page, owner.email);
  const context = await browser.newContext({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    const plain = await context.newPage();
    await plain.goto(url);
    const email = uniqueEmail('pp', 'plain');
    const invite = inviteForm(plain);
    await invite.getByLabel('Email').fill(email);
    await invite.getByLabel('Role').selectOption({ label: 'Referee' });
    await invite.getByRole('checkbox', { name: 'Away FC' }).check();
    await invite.getByRole('button', { name: 'Send invitation' }).click();
    await expect(invite.getByRole('alert')).toHaveText(
      'Only team managers and team scorers can be linked to teams',
    );
    await expect(invite.getByLabel('Email')).toHaveValue(email);
    await expect(invite.getByLabel('Role')).toHaveValue('REFEREE');
    await expect(invite.getByRole('checkbox', { name: 'Away FC' })).toBeChecked();
    await invite.getByRole('checkbox', { name: 'Away FC' }).uncheck();
    await invite.getByRole('button', { name: 'Send invitation' }).click();
    await expect(plain.getByRole('status')).toHaveText('Invitation sent');
    await readInviteLink(email);

    await person(plain, manager.email)
      .getByRole('link', { name: 'Edit teams of Mary Manager' })
      .click();
    const teams = plain.getByRole('form', { name: 'Teams of Mary Manager' });
    await teams.getByRole('checkbox', { name: 'Away FC' }).check();
    await teams.getByRole('button', { name: 'Save teams' }).click();
    await expect(person(plain, manager.email)).toContainText('Away FC');
    expect((await manager.api.orgs.list())[0]?.teamIds).toEqual([away.id]);

    await person(plain, manager.email)
      .getByRole('button', { name: 'Remove role Team manager from Mary Manager' })
      .click();
    await person(plain, manager.email).getByRole('button', { name: 'Yes, remove it' }).click();
    await expect(person(plain, manager.email)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('people are for admins only, and nobody is offered a role above their own', async ({
  page,
}) => {
  const { owner, org, home, url } = await leagueWithTeams('rights');
  const manager = await memberViaApi(owner, org, 'Mandla Manager', 'TEAM_MANAGER');
  const admin = await memberViaApi(owner, org, 'Ada Admin', 'LEAGUE_ADMIN');
  const managerId = (await owner.api.orgs.members(org.id)).find((m) => m.email === manager.email)!;
  await owner.api.orgs.setMemberTeams(org.id, managerId.userId, [home.id]);
  await owner.api.teams.archive(org.id, home.id);

  await login(page, admin.email);
  await page.goto(url);
  const options = inviteForm(page).getByLabel('Role').getByRole('option');
  await expect(options.filter({ hasText: 'League admin' })).toHaveCount(1);
  await expect(options.filter({ hasText: 'Owner' })).toHaveCount(0);
  // A role that this kind of organisation does not have.
  await expect(options.filter({ hasText: 'Club admin' })).toHaveCount(0);
  await expect(person(page, owner.email).getByRole('button')).toHaveCount(0);
  await expect(person(page, admin.email).getByRole('button')).toHaveCount(0);
  await expect(person(page, manager.email).getByRole('button')).toHaveCount(1);

  // An archived team stays linked, and is offered to nobody else.
  await expect(person(page, manager.email)).toContainText('Home FC');
  await expect(inviteForm(page).getByRole('checkbox', { name: 'Home FC' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Edit teams of Mandla Manager' }).click();
  await page
    .getByRole('form', { name: 'Teams of Mandla Manager' })
    .getByRole('button', { name: 'Save teams' })
    .click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await expect(person(page, manager.email)).toContainText('Home FC');

  await page.context().clearCookies();
  await login(page, manager.email);
  await page.goto(url);
  await expect(page).toHaveURL(`/en/orgs/${org.id}`);
  await expect(page.getByText('Team manager', { exact: true })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Teams' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'People' })).toHaveCount(0);
  await expect(page.getByText(owner.email)).toHaveCount(0);
});
