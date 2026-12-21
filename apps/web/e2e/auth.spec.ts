import { expect, test } from '@playwright/test';

// Unique per run so the spec is repeatable against a persistent database.
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const user = {
  name: 'Taka E2E',
  email: `e2e-${run}@example.com`,
  password: 'correct-horse-battery',
};
const org = { name: 'Harare Premier', slug: `harare-premier-${run}` };

test('register, create a league, log out and back in', async ({ page }) => {
  await page.goto('/en/register');
  await page.getByLabel('Name').fill(user.name);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Register' }).click();

  await expect(page).toHaveURL(/\/en\/dashboard$/);
  await expect(page.getByRole('heading', { name: `Welcome, ${user.name}` })).toBeVisible();

  await page.getByRole('link', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/en\/orgs\/new$/);
  await expect(page.getByLabel('Country')).toHaveValue('ZW');
  await page.getByLabel('Type').selectOption('LEAGUE');
  await page.getByLabel('Name').fill(org.name);
  await page.getByLabel('Slug').fill(org.slug);
  await page.getByRole('button', { name: 'Create organisation' }).click();

  await expect(page).toHaveURL(/\/en\/dashboard$/);
  const orgList = page.getByRole('list', { name: 'Your organisations' });
  await expect(orgList.getByText(org.name)).toBeVisible();
  await expect(orgList.getByText(org.slug)).toBeVisible();
  await expect(orgList.getByText('League', { exact: true })).toBeVisible();

  // The same slug again: the API error is shown translated, inline.
  await page.goto('/en/orgs/new');
  await page.getByLabel('Type').selectOption('CLUB');
  await page.getByLabel('Name').fill('Duplicate');
  await page.getByLabel('Slug').fill(org.slug);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page.locator('form').getByRole('alert')).toHaveText('That slug is already taken');
  await expect(page).toHaveURL(/\/en\/orgs\/new$/);

  await page.goto('/en/dashboard');
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/en\/login$/);

  // Logged out: protected pages bounce to login.
  await page.goto('/en/dashboard');
  await expect(page).toHaveURL(/\/en\/login$/);

  // Wrong password shows the translated API error.
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('form').getByRole('alert')).toHaveText('Invalid email or password');

  // Email is case/whitespace-insensitive.
  await page.getByLabel('Email').fill(`  ${user.email.toUpperCase()} `);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);
  await expect(page.getByRole('heading', { name: `Welcome, ${user.name}` })).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Your organisations' }).getByText(org.name),
  ).toBeVisible();
});

test('tokens are only in httpOnly cookies', async ({ page, context }) => {
  await page.goto('/en/register');
  await page.getByLabel('Name').fill('Cookie Check');
  await page.getByLabel('Email').fill(`e2e-cookie-${run}@example.com`);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  const cookies = await context.cookies();
  const session = cookies.filter((c) => c.name.startsWith('ss_'));
  expect(session.map((c) => c.name).sort()).toEqual(['ss_at', 'ss_rt']);
  for (const c of session) {
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Lax');
    expect(c.path).toBe('/');
  }
  expect(await page.evaluate(() => document.cookie)).not.toContain('ss_');
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).toBe('{}');
});

test('an expired access token is refreshed once, even under concurrent requests', async ({
  page,
  context,
}) => {
  await page.goto('/en/register');
  await page.getByLabel('Name').fill('Refresh Check');
  await page.getByLabel('Email').fill(`e2e-refresh-${run}@example.com`);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  const refreshCookie = async () =>
    (await context.cookies()).find((c) => c.name === 'ss_rt')?.value;
  // A JWT-shaped access token that expired in 1970 forces a refresh.
  const expireAccess = () =>
    context.addCookies([
      { name: 'ss_at', value: 'x.eyJleHAiOjF9.x', url: 'http://localhost:3000', httpOnly: true },
    ]);

  const before = await refreshCookie();
  await expireAccess();
  await page.goto('/en/dashboard');
  await expect(page.getByRole('heading', { name: 'Welcome, Refresh Check' })).toBeVisible();
  const afterOne = await refreshCookie();
  expect(afterOne).toBeTruthy();
  expect(afterOne).not.toBe(before);

  // Parallel requests carrying the same old refresh token must share one
  // rotation; otherwise the API sees reuse and revokes the session.
  await expireAccess();
  const responses = await Promise.all(
    [1, 2, 3].map(() => page.request.get('/en/dashboard', { maxRedirects: 0 })),
  );
  expect(responses.map((r) => r.status())).toEqual([200, 200, 200]);
  await page.goto('/en/dashboard');
  await expect(page.getByRole('heading', { name: 'Welcome, Refresh Check' })).toBeVisible();

  const res = await page.request.post('/api/session/refresh', {
    headers: { origin: 'http://localhost:3000' },
  });
  expect(res.status()).toBe(200);
  await page.goto('/en/dashboard');
  await expect(page.getByRole('heading', { name: 'Welcome, Refresh Check' })).toBeVisible();
});

test('session route handlers reject cross-origin POSTs', async ({ request }) => {
  for (const path of ['login', 'register', 'logout', 'refresh']) {
    const res = await request.post(`/api/session/${path}`, {
      headers: { origin: 'http://evil.example' },
      data: { email: user.email, password: user.password },
    });
    expect(res.status()).toBe(403);
  }
});

test('locale routing and Shona with English fallback', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/en\/login$/);

  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/en\/login$/);

  await page.goto('/sn/login');
  await expect(page.getByRole('heading', { name: 'Pinda' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pinda' })).toBeVisible();
  // `auth.email` has no Shona string yet: falls back to English, never the raw key.
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByText('auth.email')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('lang', 'sn');
});
