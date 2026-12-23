import { expect, test } from '@playwright/test';
import { createApiClient } from '@ss/sdk';
import { API_URL } from './servers.cjs';

const PASSWORD = 'correct-horse-battery';
const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('the parent picker only offers valid parents for the chosen type', async ({ page }) => {
  const email = `e2e-parents-${run}@example.com`;
  const { accessToken } = await createApiClient({
    baseUrl: API_URL,
    getAccessToken: () => null,
  }).auth.register({ displayName: 'Parents', email, password: PASSWORD });
  const api = createApiClient({ baseUrl: API_URL, getAccessToken: () => accessToken });
  const names = { FEDERATION: `Fed ${run}`, LEAGUE: `League ${run}`, CLUB: `Club ${run}` };
  for (const type of ['FEDERATION', 'LEAGUE', 'CLUB'] as const) {
    await api.orgs.create({
      type,
      name: names[type],
      slug: `p-${type.toLowerCase()}-${run}`,
      countryCode: 'ZW',
    });
  }

  await page.goto('/en/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);
  await page.goto('/en/orgs/new');

  const parent = page.getByLabel('Parent organisation');
  const options = () => parent.locator('option').allTextContents();

  await page.getByLabel('Type').selectOption('LEAGUE');
  expect(await options()).toEqual(['None (top level)', `${names.FEDERATION} (Federation)`]);

  await page.getByLabel('Type').selectOption('CLUB');
  expect(await options()).toEqual([
    'None (top level)',
    `${names.FEDERATION} (Federation)`,
    `${names.LEAGUE} (League)`,
  ]);

  await page.getByLabel('Type').selectOption('FEDERATION');
  await expect(parent).toHaveCount(0);
});
