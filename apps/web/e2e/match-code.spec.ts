import { expect, test, type Page } from '@playwright/test';
import {
  client,
  inviteAndReadLink,
  login,
  memberViaApi,
  PASSWORD,
  registerViaApi,
  uniqueEmail,
} from './helpers';
import { WEB_URL } from './servers.cjs';
import { twoTeams } from './two-teams';

const codes = (page: Page) => page.getByRole('region', { name: 'Match codes' });
const ofTeam = (page: Page, name: string) => codes(page).getByRole('group', { name });
/** The code as people read it, `ABCD-2345`. */
const shownCode = async (page: Page, team: string) =>
  (await ofTeam(page, team).getByTestId('match-code').innerText()).trim();

test('an admin gives a code out, somebody joins with it, and the admin ends it', async ({
  page,
}) => {
  const match = await twoTeams('code');
  const { org, fixture } = match;
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await login(page, match.owner.email);
  await page.goto(match.page);
  const team = ofTeam(page, fixture.away.name);
  await expect(codes(page).getByRole('group')).toHaveCount(2);
  await expect(codes(page)).toContainText('until 24 hours after kickoff');
  await expect(team).toContainText('There is no code');
  await expect(team.getByRole('button', { name: 'Cancel code' })).toHaveCount(0);

  await team.getByRole('button', { name: 'Get a code' }).click();
  await expect(team).toContainText('Nobody has joined yet');
  await expect(team.getByTestId('match-code')).toHaveText(
    /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/,
  );
  const first = await shownCode(page, fixture.away.name);
  const picture = team.getByRole('img', { name: /QR code/ });
  await expect(picture).toBeVisible();
  // Black on white with a margin, whatever the colours of the page are.
  await expect(picture.locator('rect')).toHaveAttribute('fill', '#fff');
  await expect(picture.locator('path')).toHaveAttribute('fill', '#000');
  await expect(team).toContainText('Write it down or print it now');
  await expect(ofTeam(page, fixture.home.name)).toContainText('There is no code');

  // On paper: this team's card and nothing else of the page.
  await page.emulateMedia({ media: 'print' });
  await expect(picture).toBeVisible();
  await expect(team).toContainText(first);
  await expect(page.getByRole('form', { name: 'Schedule' })).toBeHidden();
  await expect(team.getByRole('button')).toHaveCount(0);
  await page.emulateMedia({ media: 'screen' });

  const standIn = await registerViaApi('code', 'stand-in');
  const joined = await standIn.api.scoring.join(first.toLowerCase());
  expect(joined).toEqual({ orgId: org.id, fixtureId: fixture.id, teamId: fixture.away.id });

  // Shown once: afterwards only that there is one.
  await page.reload();
  await expect(team).toContainText('There is a code, valid until');
  await expect(team).toContainText('1 person has joined');
  await expect(team.getByTestId('match-code')).toHaveCount(0);
  expect((await page.content()).replaceAll('-', '')).not.toContain(first.replace('-', ''));

  // A new one takes the place of the old one, and nobody who joined is put out.
  await expect(team).toContainText('A new code replaces this one');
  await team.getByRole('button', { name: 'New code' }).click();
  await expect(team.getByTestId('match-code')).not.toHaveText(first);
  const second = await shownCode(page, fixture.away.name);
  const late = await registerViaApi('code', 'late');
  await expect(late.api.scoring.join(first)).rejects.toThrow('scoring.badCode');
  await late.api.scoring.join(second);
  await standIn.api.scoring.pack(org.id, fixture.id);

  // Asks first, with who loses access. "Keep" changes nothing.
  await team.getByRole('button', { name: 'Cancel code' }).click();
  const question = team.getByRole('alert');
  await expect(question).toBeFocused();
  await expect(question).toContainText('2 people have joined');
  await expect(question).toContainText('can no longer record');
  await team.getByRole('button', { name: 'Keep the code' }).click();
  await expect(question).toHaveCount(0);
  await standIn.api.scoring.pack(org.id, fixture.id);
  await team.getByRole('button', { name: 'Cancel code' }).click();
  await team.getByRole('button', { name: 'Yes, cancel the code' }).click();
  await expect(team).toContainText('There is no code');
  await expect(team.getByTestId('match-code')).toHaveCount(0);
  await expect(standIn.api.scoring.pack(org.id, fixture.id)).rejects.toThrow();
  await expect(late.api.scoring.join(second)).rejects.toThrow('scoring.badCode');

  for (const code of [first, second]) {
    const bare = code.replace('-', '');
    expect(asked.filter((url) => url.includes(bare) || url.includes(code))).toEqual([]);
  }
});

test('a team manager gives out codes of the own team only, a scorer none', async ({ page }) => {
  const match = await twoTeams('code-manager');
  const { owner, org, fixture } = match;
  const email = uniqueEmail('code', 'manager');
  const { accessToken } = await client().auth.register({
    displayName: 'Manager',
    email,
    password: PASSWORD,
  });
  const link = await inviteAndReadLink(owner.api, org.id, email, 'TEAM_MANAGER', [fixture.home.id]);
  await client(accessToken).orgs.acceptInvite(link.split('/').at(-1)!);
  await login(page, email);
  await page.goto(match.page);
  await expect(codes(page).getByRole('group')).toHaveCount(1);
  await ofTeam(page, fixture.home.name).getByRole('button', { name: 'Get a code' }).click();
  await expect(ofTeam(page, fixture.home.name).getByTestId('match-code')).toBeVisible();

  // Without the role the code ends. Who joined with it goes on, until an admin ends that too.
  const code = (await shownCode(page, fixture.home.name)).replace('-', '');
  const standIn = await registerViaApi('code', 'stand-in');
  await standIn.api.scoring.join(code);
  const people = await owner.api.orgs.members(org.id);
  const manager = people.find((one) => one.email === email);
  await owner.api.orgs.removeMemberRole(org.id, manager!.userId, 'TEAM_MANAGER');
  await page.context().clearCookies();
  await login(page, owner.email);
  await page.goto(match.page);
  const team = ofTeam(page, fixture.home.name);
  await expect(team).toContainText('There is no code. 1 person has joined.');
  await expect(team.getByRole('button', { name: 'Get a code' })).toBeVisible();
  await standIn.api.scoring.pack(org.id, fixture.id);
  await team.getByRole('button', { name: 'End their access' }).click();
  await expect(team.getByRole('alert')).toContainText('can no longer record');
  await team.getByRole('button', { name: 'Yes, end it' }).click();
  await expect(team).not.toContainText('has joined');
  await expect(team.getByRole('button', { name: 'End their access' })).toHaveCount(0);
  await expect(standIn.api.scoring.pack(org.id, fixture.id)).rejects.toThrow();

  const neutral = await memberViaApi(owner, org, 'Neutral', 'SCORER');
  for (const user of [match.home, neutral]) {
    await page.context().clearCookies();
    await login(page, user.email);
    await page.goto(match.page);
    await expect(page.getByRole('region', { name: 'Match events' })).toBeVisible();
    await expect(codes(page)).toHaveCount(0);
  }
});

test('the page behind the QR code opens the app, and sends the code nowhere', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  // As the picture has it, without a language.
  await page.goto('/join#ABCD2345');
  await expect(page).toHaveURL('/en/join#ABCD2345');
  await expect(page.getByText('ABCD-2345')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the app' })).toHaveAttribute(
    'href',
    'sportsscore://join/ABCD2345',
  );
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.getByText('If nothing opens')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Register' })).toHaveAttribute(
    'href',
    '/en/register',
  );
  expect(asked.filter((url) => url.includes('ABCD') && !url.includes('#'))).toEqual([]);
  expect(asked.filter((url) => new URL(url).origin !== WEB_URL)).toEqual([]);

  // Another code in the same tab, then something that is no code: it is not repeated or linked.
  await page.evaluate(() => (window.location.hash = 'wxyz-6789'));
  await expect(page.getByText('WXYZ-6789')).toBeVisible();
  for (const wrong of ['', '#ABCD234', '#%E0%A4%A', '#javascript:alert(1)']) {
    await page.goto('about:blank');
    await page.goto(`/en/join${wrong}`);
    await expect(page.getByText('There is no match code in this link')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the app' })).toHaveCount(0);
  }
});
