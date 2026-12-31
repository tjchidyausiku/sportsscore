import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login } from './helpers';
import { twoTeams } from './two-teams';

const NOTE = 'He was offside';

const flags = (page: Page) => page.getByRole('region', { name: 'Disagreements' });
const button = (page: Page, name: string) => flags(page).getByRole('button', { name, exact: true });

test('an admin agrees that an entry is wrong, after a question', async ({ page }) => {
  const match = await twoTeams('wrong');
  const entry = await match.awayGoal();
  await match.send('home', [
    { kind: 'flag', side: 'home', about: { eventOpId: entry }, note: NOTE },
  ]);
  await login(page, match.owner.email);
  await page.goto(match.page);
  await expect(flags(page)).toContainText(`${match.fixture.home.name} says this is wrong`);
  await expect(flags(page)).toContainText("Goal, Farai Moyo, 6'");
  await expect(flags(page)).toContainText(NOTE);

  await button(page, 'The entry is wrong').click();
  await expect(flags(page)).toContainText("This can't be undone");
  await button(page, 'Cancel').click();
  await expect(button(page, 'The entry stands')).toBeVisible();
  expect((await match.state()).flags).toMatchObject([{ outcome: 'open' }]);

  await button(page, 'The entry is wrong').click();
  await button(page, 'Yes, remove the entry').click();
  await expect(flags(page)).toContainText('An admin agreed');
  await expect(button(page, 'The entry is wrong')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Match events' })).toContainText('Removed');
  const { flags: after, homeScore, awayScore } = await match.state();
  expect(after).toMatchObject([{ outcome: 'upheld' }]);
  expect([homeScore, awayScore]).toEqual([0, 0]);
});

test('an admin lets an entry stand', async ({ page }) => {
  const match = await twoTeams('stands');
  const entry = await match.awayGoal();
  await match.send('home', [{ kind: 'flag', side: 'home', about: { eventOpId: entry } }]);
  await login(page, match.owner.email);
  await page.goto(match.page);
  await button(page, 'The entry stands').click();
  await button(page, 'Yes, it stands').click();
  await expect(flags(page)).toContainText('An admin let the match stand');
  const { flags: after, events } = await match.state();
  expect(after).toMatchObject([{ outcome: 'dismissed' }]);
  expect(events).toMatchObject([{ voided: false }]);
});

test('an admin adds what was missing, or says that nothing is', async ({ page }) => {
  const match = await twoTeams('missing');
  const missing = { type: 'goal', period: 1, clockMs: 7 * 60_000 };
  await match.send('home', [
    { kind: 'flag', side: 'home', missing },
    { kind: 'flag', side: 'home', missing: { ...missing, clockMs: 9 * 60_000 } },
  ]);
  await login(page, match.owner.email);
  await page.goto(match.page);

  const first = flags(page).getByRole('listitem').filter({ hasText: "8'" });
  await first.getByRole('button', { name: 'Add it' }).click();
  // The player is needed for a goal.
  await first.getByRole('button', { name: 'Add it' }).click();
  await expect(first.getByRole('alert')).toBeVisible();
  await first.getByLabel('Player').selectOption({ label: 'Farai Moyo' });
  await first.getByRole('button', { name: 'Add it' }).click();
  await expect(first).toContainText('An admin agreed');

  const second = flags(page).getByRole('listitem').filter({ hasText: "10'" });
  await second.getByRole('button', { name: 'Nothing is missing' }).click();
  await second.getByRole('button', { name: 'Yes, nothing is missing' }).click();
  await expect(second).toContainText('An admin let the match stand');

  const { flags: after, events } = await match.state();
  expect(after.map((flag) => flag.outcome)).toEqual(['upheld', 'dismissed']);
  expect(events).toMatchObject([
    { ...missing, teamId: match.fixture.away.id, playerId: match.players.away },
  ]);
});

test('an admin corrects the action and the time before adding it', async ({ page }) => {
  const match = await twoTeams('corrected');
  const missing = { type: 'goal', period: 1, clockMs: 7 * 60_000 + 30_000 };
  await match.send('home', [{ kind: 'flag', side: 'home', missing }]);
  await login(page, match.owner.email);
  await page.goto(match.page);
  const flag = flags(page);
  await button(page, 'Add it').click();
  // As the flag says, until the admin knows better.
  await expect(flag.getByLabel('Action')).toHaveValue('goal');
  await expect(flag.getByLabel('Period')).toHaveValue('1');
  await expect(flag.getByLabel('Minute')).toHaveValue('8');
  await expect(flag.getByLabel('Added time')).toHaveValue('');

  await flag.getByLabel('Action').selectOption({ label: 'Red Card' });
  await flag.getByLabel('Player').selectOption({ label: 'Farai Moyo' });
  await flag.getByLabel('Minute').fill('48');
  await button(page, 'Add it').click();
  await expect(flag.getByRole('alert')).toContainText('That minute is not in this period');
  // Nothing that was entered is lost.
  await expect(flag.getByLabel('Action')).toHaveValue('redCard');
  await expect(flag.getByLabel('Minute')).toHaveValue('48');
  expect((await match.state()).events).toEqual([]);

  await flag.getByLabel('Minute').fill('45');
  await flag.getByLabel('Added time').fill('3');
  await button(page, 'Add it').click();
  await expect(flag).toContainText('An admin agreed');
  const { events } = await match.state();
  expect(events).toMatchObject([
    {
      type: 'redCard',
      period: 1,
      clockMs: 47 * 60_000,
      teamId: match.fixture.away.id,
      playerId: match.players.away,
    },
  ]);
});

test('another action asks again for the second person', async ({ page }) => {
  const match = await twoTeams('second');
  const missing = { type: 'goal', period: 1, clockMs: 7 * 60_000 };
  await match.send('home', [{ kind: 'flag', side: 'home', missing }]);
  await login(page, match.owner.email);
  await page.goto(match.page);
  const flag = flags(page);
  await button(page, 'Add it').click();
  await flag.getByLabel('Assist').selectOption({ label: 'Farai Moyo' });
  await flag.getByLabel('Action').selectOption({ label: 'Substitution' });
  // Who gave the assist did not come on because of that.
  await expect(flag.getByLabel('Comes on')).toHaveValue('');

  // Nor after the server has refused what was entered.
  await flag.getByLabel('Comes on').selectOption({ label: 'Farai Moyo' });
  await button(page, 'Add it').click();
  await expect(flag.getByRole('alert')).toBeVisible();
  await expect(flag.getByLabel('Comes on')).not.toHaveValue('');
  await flag.getByLabel('Action').selectOption({ label: 'Goal' });
  await expect(flag.getByLabel('Assist')).toHaveValue('');
});

test('a flag that was taken back meanwhile is not blamed on an admin', async ({ page }) => {
  const match = await twoTeams('meanwhile');
  const opId = randomUUID();
  const about = { eventOpId: await match.awayGoal() };
  await match.send('home', [{ kind: 'flag', opId, side: 'home', about }]);
  await login(page, match.owner.email);
  await page.goto(match.page);
  await button(page, 'The entry is wrong').click();
  await match.send('home', [{ kind: 'withdrawFlag', flagOpId: opId }]);
  await button(page, 'Yes, remove the entry').click();
  await expect(flags(page).getByRole('alert')).toHaveText(
    'This has already been settled, so it can no longer change',
  );
  expect((await match.state()).events).toMatchObject([{ voided: false }]);
});

test('a team scorer sees the flags of their match, but decides nothing', async ({ page }) => {
  const match = await twoTeams('scorer');
  const entry = await match.awayGoal();
  await match.send('home', [
    { kind: 'flag', side: 'home', about: { eventOpId: entry }, note: NOTE },
  ]);
  await login(page, match.away.email);
  await page.goto(match.page);
  await expect(flags(page)).toContainText(NOTE);
  await expect(flags(page).getByRole('button')).toHaveCount(0);
});
