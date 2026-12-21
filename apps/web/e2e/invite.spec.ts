import { expect, test, type Page } from '@playwright/test';
import { createApiClient, type ApiClient, type Role } from '@ss/sdk';

/** See playwright.config.ts. Mailpit catches the API's SMTP mail locally. */
const API_URL = 'http://localhost:4000';
const MAILPIT = 'http://localhost:8025';
const PASSWORD = 'correct-horse-battery';

const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let n = 0;
const uniqueEmail = (tag: string) => `e2e-${tag}-${run}-${++n}@example.com`;

function client(token: string | null = null): ApiClient {
  return createApiClient({ baseUrl: API_URL, getAccessToken: () => token });
}

async function registerViaApi(name: string, email = uniqueEmail(name)) {
  const result = await client().auth.register({
    displayName: name,
    email,
    password: PASSWORD,
  });
  return { email, name, api: client(result.accessToken) };
}

/** Owner + league created through the API; returns the owner's client and the org. */
async function leagueWithOwner() {
  const owner = await registerViaApi('owner');
  const org = await owner.api.orgs.create({
    type: 'LEAGUE',
    name: `Invite League ${run}-${++n}`,
    slug: `inv-${run}-${++n}`,
    countryCode: 'ZW',
  });
  return { owner, org };
}

interface MailpitList {
  messages: { ID: string; To: { Address: string }[] }[];
}

/** Sends an invitation and returns the path of the link in the email. */
async function inviteAndReadLink(
  api: ApiClient,
  orgId: string,
  email: string,
  role: Role,
): Promise<string> {
  await api.orgs.invite(orgId, { email, role });
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await fetch(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
        );
        const list = (await res.json()) as MailpitList;
        id = list.messages.find((m) => m.To.some((to) => to.Address === email))?.ID;
        return id;
      },
      { timeout: 10_000 },
    )
    .toBeTruthy();
  const message = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
    Text: string;
  };
  const link = /https?:\/\/\S+\/invite\/[A-Za-z0-9_-]{43}/.exec(message.Text)?.[0];
  expect(link, 'invitation link in the email').toBeTruthy();
  // The email links to /invite/<token> on WEB_ORIGIN; the middleware adds the locale.
  const path = new URL(link!).pathname;
  expect(path).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);
  return path;
}

async function login(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
}

const orgRow = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Your organisations' }).getByRole('listitem').filter({
    hasText: name,
  });

test('an emailed invitation: logged out -> register -> accept -> dashboard shows the role', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner();
  const invitee = uniqueEmail('invitee');
  const path = await inviteAndReadLink(owner.api, org.id, invitee, 'SCORER');

  await page.goto(path);
  const token = path.split('/').pop()!;
  await expect(page).toHaveURL(`/en/login?next=${encodeURIComponent(`/en/invite/${token}`)}`);
  await expect(page.getByText('Log in or register to accept your invitation.')).toBeVisible();

  // No account yet: the Register link keeps the return path.
  await page.getByRole('link', { name: 'Register' }).click();
  await expect(page).toHaveURL(`/en/register?next=${encodeURIComponent(`/en/invite/${token}`)}`);
  await page.getByLabel('Name').fill('Invited Scorer');
  await page.getByLabel('Email').fill(invitee);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();

  await expect(page).toHaveURL(`/en/invite/${token}`);
  await expect(page.getByRole('heading', { name: 'Accept invitation' })).toBeVisible();
  await page.getByRole('button', { name: 'Accept invitation' }).click();

  await expect(page).toHaveURL(/\/en\/dashboard$/);
  const row = orgRow(page, org.name);
  await expect(row).toBeVisible();
  await expect(row.getByText('Scorer', { exact: true })).toBeVisible();
  await expect(row.getByText('League', { exact: true })).toBeVisible();
});

test('viewing the invite page does not accept; the button does, once', async ({ page }) => {
  const { owner, org } = await leagueWithOwner();
  const invitee = await registerViaApi('viewer');
  const path = await inviteAndReadLink(owner.api, org.id, invitee.email, 'LEAGUE_ADMIN');
  const token = path.split('/').pop()!;

  // Existing account, logged out: login returns to the invitation.
  await page.goto(path);
  await expect(page).toHaveURL(/\/en\/login\?next=/);
  await login(page, invitee.email);
  await expect(page).toHaveURL(`/en/invite/${token}`);
  await expect(page.getByText(`Signed in as ${invitee.email}`)).toBeVisible();

  // GETs (a reload, a prefetcher/scanner fetching the URL) change nothing.
  await page.reload();
  for (const p of [path, `/en/invite/${token}`]) {
    expect((await page.request.get(p)).status()).toBe(200);
  }
  expect((await invitee.api.orgs.list()).map((o) => o.id)).not.toContain(org.id);

  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);
  await expect(orgRow(page, org.name).getByText('League admin', { exact: true })).toBeVisible();
  const joined = (await invitee.api.orgs.list()).find((o) => o.id === org.id);
  expect(joined?.roles).toEqual(['LEAGUE_ADMIN']);

  // A second accept shows the translated 410.
  await page.goto(path);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('form').getByRole('alert')).toHaveText(
    'This invitation has already been used',
  );
});

test('invite errors are translated (wrong account 403, unknown token 404)', async ({ page }) => {
  const { owner, org } = await leagueWithOwner();
  const path = await inviteAndReadLink(owner.api, org.id, uniqueEmail('someone'), 'FAN');
  const other = await registerViaApi('other');

  await page.goto('/en/login');
  await login(page, other.email);
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  await page.goto(path);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('form').getByRole('alert')).toHaveText(
    'This invitation was sent to a different email address',
  );

  await page.goto(`/en/invite/${'A'.repeat(43)}`);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.locator('form').getByRole('alert')).toHaveText('Invitation not found');

  // A malformed token never reaches the API.
  await page.goto('/en/invite/not-a-token');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('Invitation not found');
  await expect(page.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);
});

test('login ignores an unsafe next and goes to the dashboard', async ({ page }) => {
  const user = await registerViaApi('next');
  for (const next of ['//evil.example/en/x', 'https://evil.example/', '/\\evil.example']) {
    await page.context().clearCookies();
    await page.goto(`/en/login?next=${encodeURIComponent(next)}`);
    await login(page, user.email);
    await expect(page).toHaveURL(/^http:\/\/localhost:3100\/en\/dashboard$/);
  }
});
