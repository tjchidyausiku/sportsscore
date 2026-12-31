import { expect, test, type Page } from '@playwright/test';
import type { SideKey } from '@ss/sdk';
import { login } from './helpers';
import { twoTeams } from './two-teams';

const REASON = 'The away team left before signing';

/** A match that both teams recorded, 0 – 1, and that is over. `done`: both entered everything. */
async function finished(tag: string, { done = true } = {}) {
  const match = await twoTeams(tag);
  await match.awayGoal();
  if (done) {
    await match.send('away', [{ kind: 'done', side: 'away' }]);
    await match.send('home', [{ kind: 'done', side: 'home' }]);
  }
  await match.send('home', [{ kind: 'finish' }]);
  const sign = async (side: SideKey) => {
    const { recordHash } = await match.state();
    await match[side].api.scoring.sign(match.org.id, match.fixture.id, {
      side,
      recordHash: recordHash ?? '',
    });
  };
  const { home, away } = match.fixture;
  return { ...match, sign, waiting: `/en/orgs/${match.org.id}/waiting`, teams: { home, away } };
}

const signatures = (page: Page) => page.getByRole('region', { name: 'Signatures' });
const confirm = (page: Page) =>
  signatures(page).getByRole('button', { name: 'Confirm this result' });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Organisation' });

test('the waiting list says what each result waits for, until both teams have signed', async ({
  page,
}) => {
  const match = await finished('waiting', { done: false });
  const { home, away } = match.teams;
  await match.send('home', [
    { kind: 'done', side: 'home' },
    { kind: 'flag', side: 'home', missing: { type: 'goal', period: 1, clockMs: 60_000 } },
  ]);
  await login(page, match.owner.email);
  await page.goto(match.page);
  await nav(page).getByRole('link', { name: 'Results to confirm' }).click();
  await expect(page).toHaveURL(match.waiting);
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: home.name }).first();
  await expect(row).toContainText('1 disagreement to settle');
  await expect(row).toContainText(`${away.name} has not said that everything is entered`);
  await expect(row).not.toContainText(`${home.name} has not said`);
  await expect(row).toContainText(`${home.name} has not signed`);
  await row.getByRole('link').click();
  await expect(page).toHaveURL(match.page);
  await expect(signatures(page)).toContainText('1 disagreement to settle');
  // Until then there is nothing to confirm.
  await expect(confirm(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Nothing is missing' }).click();
  await page.getByRole('button', { name: 'Yes, nothing is missing' }).click();
  await expect(confirm(page)).toBeVisible();
  await match.send('away', [{ kind: 'done', side: 'away' }]);
  await match.sign('home');
  await page.goto(match.waiting);
  await expect(row).not.toContainText(`${home.name} has not signed`);
  await expect(row).toContainText(`${away.name} has not signed`);
  await match.sign('away');
  await page.reload();
  await expect(page.getByText('No result is waiting.')).toBeVisible();
  await page.goto(match.page);
  await expect(signatures(page)).toContainText('Both teams have signed this result');
  await expect(signatures(page)).toContainText('Home Scorer');
  await expect(signatures(page)).toContainText('Away Scorer');
  await expect(confirm(page)).toHaveCount(0);
});

test('an admin confirms with a reason, and only what the page showed', async ({ page }) => {
  const match = await finished('confirm');
  await login(page, match.owner.email);
  await page.goto(match.page);
  await expect(signatures(page)).toContainText('0 – 1');
  await signatures(page).getByLabel('Reason').fill(REASON);
  // A goal arrives while the admin reads.
  await match.awayGoal();
  await confirm(page).click();
  await expect(signatures(page).getByRole('alert')).toContainText('The match has changed');
  await expect(signatures(page)).toContainText('0 – 2');
  await expect(signatures(page).getByLabel('Reason')).toHaveValue(REASON);
  expect((await match.state()).verification).toBe('provisional');

  await confirm(page).click();
  await expect(signatures(page)).toContainText('The league has confirmed this result');
  await expect(signatures(page)).toContainText(`Reason: ${REASON}`);
  await expect(confirm(page)).toHaveCount(0);
  expect(await match.state()).toMatchObject({
    verification: 'league',
    officialScore: { home: 0, away: 2 },
  });
});

test('a typed result over a signed one asks first, and names the signatures', async ({ page }) => {
  const match = await finished('typed');
  await match.sign('home');
  await match.sign('away');
  await login(page, match.owner.email);
  await page.goto(match.page);
  const form = page.getByRole('form', { name: 'Result' });
  await form.getByLabel('Score').first().fill('3');
  await form.getByRole('button', { name: 'Save result' }).click();
  await expect(form.getByRole('alert')).toContainText(
    'The teams have signed this result with their accounts. Their signatures are removed.',
  );
  // Who signed is not in the question, nor hidden in it.
  expect(await form.innerHTML()).not.toMatch(/Home Scorer|Away Scorer/);
  expect((await match.state()).verification).toBe('confirmed');
  await form.getByRole('button', { name: 'Yes, save this result' }).click();
  await expect.poll(async () => (await match.state()).resultSource).toBe('MANUAL');
  expect(await match.state()).toMatchObject({ verification: null, signOffs: [] });
});

test('a team scorer sees who signed, but confirms nothing and has no waiting list', async ({
  page,
}) => {
  const match = await finished('scorer');
  await match.sign('home');
  await login(page, match.away.email);
  await page.goto(match.page);
  await expect(signatures(page)).toContainText('Home Scorer');
  await expect(signatures(page)).toContainText(`${match.teams.away.name} has not signed`);
  await expect(confirm(page)).toHaveCount(0);
  await expect(nav(page).getByRole('link', { name: 'Results to confirm' })).toHaveCount(0);
  await page.goto(match.waiting);
  await expect(page).toHaveURL(`/en/orgs/${match.org.id}`);
});
