import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  inviteAndReadLink,
  leagueWithOwner,
  login,
  registerViaApi,
  run,
  siteAddress,
  type TestUser,
} from './helpers';
import { WEB_URL } from './servers.cjs';

/** A real 1x1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const image = (buffer: Buffer = PNG) => ({ name: 'logo.png', mimeType: 'image/png', buffer });
/** Starts like a PNG; only its size matters. */
const oversized = (megabytes: number) => {
  const bytes = Buffer.alloc(Math.round(megabytes * 1024 * 1024));
  PNG.copy(bytes);
  return image(bytes);
};
const TOO_LARGE = 'The image must be 2 MB or smaller';

const form = (page: Page, name: string) => page.getByRole('form', { name });
const settings = (page: Page) => form(page, 'Site settings');

/** A league with its owner signed in; `open` goes to a workspace path and waits for scripts. */
async function signedIn(page: Page, tag: string) {
  const { owner, org } = await leagueWithOwner('site', tag);
  await login(page, owner.email);
  const open = async (path: string) => {
    await page.goto(`/en/orgs/${org.id}${path}`);
    await page.waitForLoadState('networkidle');
  };
  return { owner, org, open };
}

/** A second tab on the same session, with JavaScript off. */
async function withoutScripts(
  browser: Browser,
  page: Page,
  run: (plain: Page) => Promise<void>,
): Promise<void> {
  const context = await browser.newContext({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

test('an admin brands and publishes the site', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'brand');
  await open('');
  await page
    .getByRole('navigation', { name: 'Organisation' })
    .getByRole('link', { name: 'Website' })
    .click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/site`);
  await expect(page.getByText('Your website is not published.')).toBeVisible();
  await expect(page.getByRole('link', { name: siteAddress(org.slug) })).toHaveAttribute(
    'href',
    siteAddress(org.slug),
  );

  const logo = page.getByRole('img', { name: `${org.name} logo` });
  await expect(logo).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove logo' })).toHaveCount(0);
  await form(page, 'Logo').getByLabel('Logo image').setInputFiles(image());
  await form(page, 'Logo').getByRole('button', { name: 'Upload logo' }).click();
  await expect(logo).toHaveAttribute('src', /^\/media\/[0-9a-f-]{36}\.webp$/);
  await expect.poll(() => logo.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);

  await settings(page).getByLabel('Main colour').fill('#0A7D4B');
  await settings(page).getByLabel('Tagline').fill('Football for everyone');
  await settings(page).getByLabel('About').fill('First line\nSecond <b>line</b>');
  await settings(page).getByLabel('Contact email').fill('info@example.com');
  await settings(page).getByLabel('Contact phone').fill('+263 77 000 0000');
  await settings(page).getByLabel('Facebook link').fill('https://facebook.com/example');
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(settings(page).getByRole('status')).toHaveText('Saved');
  await expect(settings(page).getByLabel('Main colour')).toHaveValue('#0a7d4b');
  // Saving does not publish.
  expect((await owner.api.site.get(org.id)).published).toBe(false);

  // Publishing is its own button and leaves what is being typed alone.
  await settings(page).getByLabel('Tagline').fill('Not saved yet');
  await page.getByRole('button', { name: 'Publish website' }).click();
  await expect(page.getByText('Your website is published.')).toBeVisible();
  await expect(settings(page).getByLabel('Tagline')).toHaveValue('Not saved yet');

  await page.reload();
  await expect(page.getByText('Your website is published.')).toBeVisible();
  await expect(logo).toBeVisible();
  await expect(settings(page).getByLabel('Main colour')).toHaveValue('#0a7d4b');
  await expect(settings(page).getByLabel('Tagline')).toHaveValue('Football for everyone');
  await expect(settings(page).getByLabel('About')).toHaveValue('First line\nSecond <b>line</b>');
  await expect(settings(page).getByLabel('Contact email')).toHaveValue('info@example.com');
  await expect(settings(page).getByLabel('Contact phone')).toHaveValue('+263 77 000 0000');
  await expect(settings(page).getByLabel('Facebook link')).toHaveValue(
    'https://facebook.com/example',
  );

  // Unpublishing asks first.
  await page.getByRole('link', { name: 'Unpublish website' }).click();
  await expect(page.getByRole('heading', { name: 'Unpublish the website?' })).toBeVisible();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Unpublish the website?' })).toHaveCount(0);
  expect((await owner.api.site.get(org.id)).published).toBe(true);
  await page.getByRole('link', { name: 'Unpublish website' }).click();
  await page.getByRole('button', { name: 'Yes, unpublish' }).click();
  await expect(page.getByText('Your website is not published.')).toBeVisible();
  expect((await owner.api.site.get(org.id)).published).toBe(false);

  // An upload's "Saved" goes with the logo.
  await form(page, 'Logo').getByLabel('Logo image').setInputFiles(image());
  await form(page, 'Logo').getByRole('button', { name: 'Upload logo' }).click();
  await expect(form(page, 'Logo').getByRole('status')).toHaveText('Saved');
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await expect(logo).toHaveCount(0);
  await expect(form(page, 'Logo').getByRole('status')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove logo' })).toHaveCount(0);
});

test('turning on player names explains who stays hidden', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'names');
  await open('/site');
  const names = settings(page).getByRole('checkbox', { name: 'Show player names' });
  await expect(names).not.toBeChecked();
  const explanation =
    'Never named: under-18s, players you hide, and players without a date of birth who have played for or been in an age-group team. You need your players’ permission before showing their names.';
  await expect(settings(page).getByText(explanation)).toBeVisible();
  await expect(names).toHaveAccessibleDescription(explanation);

  await names.check();
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(settings(page).getByRole('status')).toHaveText('Saved');
  await expect(names).toBeChecked();
  expect((await owner.api.site.get(org.id)).showPlayers).toBe(true);

  await names.uncheck();
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await owner.api.site.get(org.id)).showPlayers).toBe(false);
  await expect(names).not.toBeChecked();
});

test('a refused colour keeps what was typed', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'colour');
  await open('/site');
  const colour = settings(page).getByLabel('Main colour');
  await colour.fill('greenish');
  await settings(page).getByLabel('Tagline').fill('Kept tagline');
  await settings(page).getByRole('checkbox', { name: 'Show player names' }).check();
  await settings(page).getByLabel('X link').fill('http://x.example');
  await settings(page).getByRole('button', { name: 'Save changes' }).click();

  await expect(settings(page).getByRole('alert')).toHaveText(
    'Please check the form and try again.',
  );
  await expect(colour).toHaveValue('greenish');
  await expect(colour).toHaveAttribute('aria-invalid', 'true');
  await expect(colour).toHaveAccessibleDescription(/Enter a colour as # and six/);
  await expect(settings(page).getByLabel('X link')).toHaveAccessibleDescription(
    /starting with https:\/\//,
  );
  await expect(settings(page).getByLabel('Tagline')).toHaveValue('Kept tagline');
  await expect(settings(page).getByRole('checkbox', { name: 'Show player names' })).toBeChecked();
  expect((await owner.api.site.get(org.id)).tagline).toBeNull();

  await colour.fill('#123456');
  await settings(page).getByLabel('X link').fill('');
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(settings(page).getByRole('status')).toHaveText('Saved');
  await expect(settings(page).getByRole('alert')).toHaveCount(0);
  await expect(colour).not.toHaveAttribute('aria-invalid', 'true');
});

test('an oversized logo shows a clear message', async ({ page, browser }) => {
  const { owner, org, open } = await signedIn(page, 'big');
  await open('/site');
  const file = form(page, 'Logo').getByLabel('Logo image');
  const upload = form(page, 'Logo').getByRole('button', { name: 'Upload logo' });
  for (const megabytes of [2.5, 5]) {
    await open('/site');
    await file.setInputFiles(oversized(megabytes));
    await upload.click();
    await expect(form(page, 'Logo').getByRole('alert'), `${megabytes} MB`).toHaveText(TOO_LARGE);
    await expect(file).toHaveAccessibleDescription(new RegExp(TOO_LARGE));
  }
  await upload.click();
  await expect(form(page, 'Logo').getByRole('alert')).toHaveText(TOO_LARGE);
  expect((await owner.api.site.get(org.id)).logoUrl).toBeNull();

  // Without JavaScript the server's own answer is shown, and a valid file uploads.
  const ctx = await browser.newContext({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    const plain = await ctx.newPage();
    await plain.goto(`/en/orgs/${org.id}/site`);
    await form(plain, 'Logo').getByLabel('Logo image').setInputFiles(oversized(2.5));
    await form(plain, 'Logo').getByRole('button', { name: 'Upload logo' }).click();
    await expect(form(plain, 'Logo').getByRole('alert')).toHaveText(TOO_LARGE);
    await form(plain, 'Logo').getByRole('button', { name: 'Upload logo' }).click();
    await expect(form(plain, 'Logo').getByRole('alert')).toHaveText('Choose an image first.');
    await form(plain, 'Logo').getByLabel('Logo image').setInputFiles(image());
    await form(plain, 'Logo').getByRole('button', { name: 'Upload logo' }).click();
    await expect(plain.getByRole('img', { name: `${org.name} logo` })).toBeVisible();
  } finally {
    await ctx.close();
  }
});

test('an admin hides one player', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'hide');
  const hidden = await owner.api.players.create(org.id, {
    firstName: 'Rudo',
    lastName: 'Hidden',
    gender: 'FEMALE',
  });
  const shown = await owner.api.players.create(org.id, {
    firstName: 'Tari',
    lastName: 'Shown',
    gender: 'MALE',
  });
  await open(`/players/${hidden.id}`);
  const box = form(page, 'Edit player').getByRole('checkbox', {
    name: 'Hide from the public website',
  });
  await expect(box).not.toBeChecked();
  await box.check();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/players`);
  expect((await owner.api.players.get(org.id, hidden.id)).hiddenFromPublic).toBe(true);
  expect((await owner.api.players.get(org.id, shown.id)).hiddenFromPublic).toBe(false);

  await open(`/players/${hidden.id}`);
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/players`);
  expect((await owner.api.players.get(org.id, hidden.id)).hiddenFromPublic).toBe(false);
});

test('an admin sets a team crest', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'crest');
  const team = await owner.api.teams.create(org.id, {
    name: 'Crest FC',
    sport: 'football',
    gender: 'MEN',
  });
  await open(`/teams/${team.id}`);
  const crest = page.getByRole('img', { name: 'Crest FC crest' });
  await expect(crest).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove crest' })).toHaveCount(0);
  await form(page, 'Crest').getByLabel('Crest image').setInputFiles(image());
  await form(page, 'Crest').getByRole('button', { name: 'Upload crest' }).click();
  await expect(crest).toHaveAttribute('src', /^\/media\/[0-9a-f-]{36}\.webp$/);
  expect((await owner.api.teams.get(org.id, team.id)).logoUrl).toBe(
    await crest.getAttribute('src'),
  );
  await page.getByRole('button', { name: 'Remove crest' }).click();
  await expect(crest).toHaveCount(0);
  expect((await owner.api.teams.get(org.id, team.id)).logoUrl).toBeNull();
});

test('an admin writes, publishes, edits and deletes a post', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'news');
  const title = `Opening day </script><script>window.hacked=1</script> ${run}`;
  await open('/site');
  await page.getByRole('link', { name: 'Manage news' }).click();
  await expect(page.getByText('No news posts yet.')).toBeVisible();
  await page.getByRole('link', { name: 'New post' }).click();
  await page.waitForLoadState('networkidle');

  const create = form(page, 'New post');
  await create.getByLabel('Text').fill('We start on Saturday.\nBring <b>boots</b>.');
  await create.getByRole('button', { name: 'Save draft' }).click();
  await expect(create.getByRole('alert')).toHaveText('Please check the form and try again.');
  await expect(create.getByLabel('Title')).toHaveAttribute('aria-invalid', 'true');
  await expect(create.getByLabel('Text')).toHaveValue('We start on Saturday.\nBring <b>boots</b>.');
  await create.getByLabel('Title').fill(title);
  await create.getByRole('button', { name: 'Save draft' }).click();

  await expect(page).toHaveURL(new RegExp(`/en/orgs/${org.id}/site/news/[^/]+\\?saved=1$`));
  await expect(page.getByRole('status')).toHaveText('Saved');
  const editor = form(page, 'Edit post');
  const postUrl = new URL(page.url()).pathname;
  const row = page.getByRole('list', { name: 'News' }).getByRole('listitem');
  await open('/site/news');
  await expect(row).toContainText(title);
  await expect(row).toContainText('Draft');

  // Publishing saves what is in the fields too.
  await row.getByRole('link', { name: title }).click();
  await page.waitForLoadState('networkidle');
  await editor.getByLabel('Text').fill('Kickoff moved to Sunday.');
  await editor.getByRole('button', { name: 'Save and publish' }).click();
  await expect(editor.getByRole('status')).toHaveText('Saved');
  const [post] = await owner.api.news.list(org.id);
  expect(post).toMatchObject({ title, body: 'Kickoff moved to Sunday.' });
  expect(post?.publishedAt).not.toBeNull();
  // The date is in the organisation's time zone.
  const published = new Intl.DateTimeFormat('en', {
    timeZone: org.timezone,
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(new Date(post!.publishedAt!));
  await open('/site/news');
  await expect(row).toContainText(`Published ${published}`);

  await page.goto(postUrl);
  await page.waitForLoadState('networkidle');
  await editor.getByLabel('Title').fill('Opening day');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor.getByRole('status')).toHaveText('Saved');
  await expect(editor.getByLabel('Title')).toHaveValue('Opening day');
  expect((await owner.api.news.get(org.id, post!.id)).publishedAt).toBe(post!.publishedAt);

  await editor.getByLabel('Text').fill('Back to draft.');
  await editor.getByRole('button', { name: 'Save and unpublish' }).click();
  await expect(editor.getByRole('button', { name: 'Save and publish' })).toBeVisible();
  expect(await owner.api.news.get(org.id, post!.id)).toMatchObject({
    body: 'Back to draft.',
    publishedAt: null,
  });

  await page.getByRole('link', { name: 'Delete post' }).click();
  await expect(page.getByRole('heading', { name: 'Delete this post?' })).toBeVisible();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Delete this post?' })).toHaveCount(0);
  expect(await owner.api.news.list(org.id)).toHaveLength(1);
  await page.getByRole('link', { name: 'Delete post' }).click();
  await page.getByRole('button', { name: 'Yes, delete this post' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/site/news`);
  await expect(page.getByText('No news posts yet.')).toBeVisible();
  expect(await owner.api.news.list(org.id)).toHaveLength(0);
});

test('a scorer sees the settings and news read-only', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('site', 'readonly');
  await owner.api.site.update(org.id, {
    published: true,
    tagline: 'Read me',
    contactEmail: 'read@example.com',
  });
  await owner.api.site.setLogo(org.id, PNG, 'image/png');
  const post = await owner.api.news.create(org.id, { title: 'A post', body: 'Its text' });
  const scorer: TestUser = await registerViaApi('site', 'scorer');
  const link = await inviteAndReadLink(owner.api, org.id, scorer.email, 'SCORER');
  await login(page, scorer.email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);

  const noControls = async () => {
    const main = page.getByRole('main');
    for (const role of ['button', 'textbox', 'checkbox', 'form'] as const) {
      await expect(main.getByRole(role), role).toHaveCount(0);
    }
    await expect(main.locator('input, textarea, select, button, form')).toHaveCount(0);
  };

  await page.goto(`/en/orgs/${org.id}/site`);
  await expect(page.getByText('Your website is published.')).toBeVisible();
  await expect(page.getByText('Read me')).toBeVisible();
  await expect(page.getByText('read@example.com')).toBeVisible();
  await expect(page.getByRole('img', { name: `${org.name} logo` })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Unpublish website' })).toHaveCount(0);
  await noControls();

  await page.goto(`/en/orgs/${org.id}/site?unpublish=1`);
  await noControls();

  await page.goto(`/en/orgs/${org.id}/site/news`);
  await expect(page.getByRole('link', { name: 'New post' })).toHaveCount(0);
  await page.getByRole('link', { name: 'A post' }).click();
  await expect(page.getByRole('heading', { name: 'A post' })).toBeVisible();
  await expect(page.getByText('Its text')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Delete post' })).toHaveCount(0);
  await noControls();

  await page.goto(`/en/orgs/${org.id}/site/news/${post.id}?delete=1`);
  await noControls();
  await page.goto(`/en/orgs/${org.id}/site/news/new`);
  await expect(page).toHaveURL(`/en/orgs/${org.id}/site/news`);
});

test('a tab in the About text marks that field and keeps the text', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'tab');
  await open('/site');
  const about = settings(page).getByLabel('About');
  await about.fill('Before\tafter');
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(about).toHaveAttribute('aria-invalid', 'true');
  await expect(about).toHaveAccessibleDescription(
    'This text is too long or has characters that are not allowed.',
  );
  await expect(about).toHaveValue('Before\tafter');
  await expect(settings(page).getByLabel('Tagline')).not.toHaveAttribute('aria-invalid', 'true');
  expect((await owner.api.site.get(org.id)).about).toBeNull();
});

test('an old settings page does not turn player names back on', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'stale');
  const showPlayers = async () => (await owner.api.site.get(org.id)).showPlayers;
  const names = settings(page).getByRole('checkbox', { name: 'Show player names' });
  const tagline = settings(page).getByLabel('Tagline');
  const save = async () => {
    await settings(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(settings(page).getByRole('status')).toHaveText('Saved');
  };

  // Another admin turns names off after this page was opened.
  await owner.api.site.update(org.id, { showPlayers: true });
  await open('/site');
  await expect(names).toBeChecked();
  await owner.api.site.update(org.id, { showPlayers: false });
  await tagline.fill('An unrelated edit');
  await save();
  expect(await showPlayers()).toBe(false);
  await expect(names).not.toBeChecked();
  await tagline.fill('A second one');
  await save();
  expect(await showPlayers()).toBe(false);

  // Publishing refreshes the page under the form.
  await owner.api.site.update(org.id, { showPlayers: true });
  await open('/site');
  await names.uncheck();
  await names.check();
  await owner.api.site.update(org.id, { showPlayers: false });
  await page.getByRole('button', { name: 'Publish website' }).click();
  await expect(page.getByText('Your website is published.')).toBeVisible();
  await tagline.fill('After publishing');
  await save();
  expect(await showPlayers()).toBe(false);

  // A refused save, then a good one, still leaves the other admin's choice.
  await owner.api.site.update(org.id, { showPlayers: true });
  await open('/site');
  await owner.api.site.update(org.id, { showPlayers: false });
  await settings(page).getByLabel('Main colour').fill('bad');
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(settings(page).getByRole('alert')).toBeVisible();
  await settings(page).getByLabel('Main colour').fill('');
  await save();
  expect(await showPlayers()).toBe(false);

  // A deliberate change is saved, also on the second try.
  await open('/site');
  await names.check();
  await settings(page).getByLabel('Main colour').fill('bad');
  await settings(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(settings(page).getByRole('alert')).toBeVisible();
  await settings(page).getByLabel('Main colour').fill('');
  await save();
  expect(await showPlayers()).toBe(true);
});

test('an old player page does not unhide the player', async ({ page }) => {
  const { owner, org, open } = await signedIn(page, 'stalep');
  const player = await owner.api.players.create(org.id, {
    firstName: 'Rudo',
    lastName: 'Stale',
    gender: 'FEMALE',
  });
  const hidden = async () => (await owner.api.players.get(org.id, player.id)).hiddenFromPublic;
  const edit = form(page, 'Edit player');
  const save = edit.getByRole('button', { name: 'Save changes' });

  await open(`/players/${player.id}`);
  await owner.api.players.update(org.id, player.id, { hiddenFromPublic: true });
  await edit.getByLabel('Display name').fill('Ru');
  await save.click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/players`);
  expect(await hidden()).toBe(true);

  // Refused first: the second try must not count the old box as a change.
  await owner.api.players.update(org.id, player.id, { hiddenFromPublic: false });
  await open(`/players/${player.id}`);
  await owner.api.players.update(org.id, player.id, { hiddenFromPublic: true });
  await edit.getByLabel('First name').fill('');
  await save.click();
  await expect(edit.getByRole('alert')).toBeVisible();
  await edit.getByLabel('First name').fill('Rudo');
  await save.click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/players`);
  expect(await hidden()).toBe(true);
});

test('old player and team pages do not undo what hides a child', async ({ page, browser }) => {
  const { owner, org, open } = await signedIn(page, 'stalec');
  const { api } = owner;
  const player = await api.players.create(org.id, {
    firstName: 'Rudo',
    lastName: 'Stale',
    gender: 'FEMALE',
    dateOfBirth: '1990-01-01',
  });
  const team = await api.teams.create(org.id, {
    name: 'Juniors',
    sport: 'football',
    gender: 'WOMEN',
  });
  const venue = await api.venues.create(org.id, { name: 'Gwanzura' });
  /** What the other admin stores, over whatever the last round left. */
  const reset = async () => {
    await api.players.update(org.id, player.id, {
      firstName: 'Rudo',
      dateOfBirth: '1990-01-01',
      gender: 'FEMALE',
    });
    await api.teams.update(org.id, team.id, {
      name: 'Juniors',
      ageGroup: null,
      gender: 'WOMEN',
      homeVenueId: null,
    });
  };
  const otherAdminOnPlayer = () =>
    api.players.update(org.id, player.id, {
      firstName: 'Ruth',
      dateOfBirth: '2014-05-06',
      gender: 'OTHER',
    });
  const otherAdminOnTeam = () =>
    api.teams.update(org.id, team.id, {
      name: 'Girls',
      ageGroup: 'U15',
      gender: 'MIXED',
      homeVenueId: venue.id,
    });

  /** Edits one unrelated field of each old page, `refused` first or not. */
  async function editOldPages(on: Page, go: (path: string) => Promise<unknown>, refused: boolean) {
    const tag = refused ? 'B' : 'A';
    await reset();
    await go(`/players/${player.id}`);
    await otherAdminOnPlayer();
    const editPlayer = form(on, 'Edit player');
    if (refused) {
      await editPlayer.getByLabel('Last name').fill('');
      await editPlayer.getByRole('button', { name: 'Save changes' }).click();
      await expect(editPlayer.getByRole('alert')).toBeVisible();
      await editPlayer.getByLabel('Last name').fill('Stale');
    }
    await editPlayer.getByLabel('Display name').fill(`Ru ${tag}`);
    await editPlayer.getByRole('button', { name: 'Save changes' }).click();
    await expect(on).toHaveURL(`/en/orgs/${org.id}/players`);
    expect(await api.players.get(org.id, player.id)).toMatchObject({
      firstName: 'Ruth',
      displayName: `Ru ${tag}`,
      dateOfBirth: '2014-05-06',
      gender: 'OTHER',
    });

    await go(`/teams/${team.id}`);
    await otherAdminOnTeam();
    const editTeam = form(on, 'Edit team');
    if (refused) {
      await editTeam.getByLabel('Name', { exact: true }).fill('');
      await editTeam.getByRole('button', { name: 'Save changes' }).click();
      await expect(editTeam.getByRole('alert')).toBeVisible();
      await editTeam.getByLabel('Name', { exact: true }).fill('Juniors');
    }
    await editTeam.getByLabel('Short name').fill(`J${tag}`);
    await editTeam.getByRole('button', { name: 'Save changes' }).click();
    await expect(on).toHaveURL(`/en/orgs/${org.id}/teams`);
    expect(await api.teams.get(org.id, team.id)).toMatchObject({
      name: 'Girls',
      shortName: `J${tag}`,
      ageGroup: 'U15',
      gender: 'MIXED',
      homeVenueId: venue.id,
    });
  }

  await editOldPages(page, open, false);
  await editOldPages(page, open, true);
  await withoutScripts(browser, page, async (plain) => {
    const go = (path: string) => plain.goto(`/en/orgs/${org.id}${path}`);
    await editOldPages(plain, go, false);
    await editOldPages(plain, go, true);
  });

  // A refresh under the open form (a new crest) does not turn old text into a change.
  await reset();
  await api.teams.update(org.id, team.id, { ageGroup: 'U13' });
  await open('/teams');
  await page.getByRole('link', { name: 'Juniors' }).click();
  await expect(form(page, 'Edit team').getByLabel('Age group')).toHaveValue('U13');
  await api.teams.update(org.id, team.id, { ageGroup: 'U15' });
  await form(page, 'Crest').getByLabel('Crest image').setInputFiles(image());
  await form(page, 'Crest').getByRole('button', { name: 'Upload crest' }).click();
  await expect(page.getByRole('img', { name: /Juniors/ })).toBeVisible();
  await form(page, 'Edit team').getByLabel('Short name').fill('JC');
  await form(page, 'Edit team').getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/teams`);
  expect(await api.teams.get(org.id, team.id)).toMatchObject({ shortName: 'JC', ageGroup: 'U15' });

  // What is changed is saved, clearing included.
  await open(`/players/${player.id}`);
  await form(page, 'Edit player').getByLabel('Date of birth').fill('');
  await form(page, 'Edit player').getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(`/en/orgs/${org.id}/players`);
  expect((await api.players.get(org.id, player.id)).dateOfBirth).toBeNull();
});

test('old settings and news pages do not bring back text another admin removed', async ({
  page,
  browser,
}) => {
  const { owner, org, open } = await signedIn(page, 'stalet');
  const { api } = owner;
  const TEXT = 'Call Rudo\n\nat home.';
  const site = {
    tagline: 'Old line',
    about: TEXT,
    contactEmail: 'rudo@example.com',
    contactPhone: '0771 000 000',
    facebookUrl: 'https://facebook.com/rudo',
  };
  const cleared = Object.fromEntries(Object.keys(site).map((name) => [name, null]));
  const post = await api.news.create(org.id, { title: 'Report', body: TEXT });
  const saveOf = (on: Page, name: string) =>
    form(on, name).getByRole('button', { name: /^Save( changes)?$/ });
  const saved = (on: Page, name: string) =>
    expect(form(on, name).getByRole('status')).toHaveText('Saved');

  async function editOldPages(on: Page, go: (path: string) => Promise<unknown>, refused: boolean) {
    const tag = refused ? '#222222' : '#111111';
    await api.site.update(org.id, { ...site, primaryColor: '#000000' });
    await go('/site');
    await api.site.update(org.id, cleared);
    const colour = settings(on).getByLabel('Main colour');
    if (refused) {
      await colour.fill('bad');
      await saveOf(on, 'Site settings').click();
      await expect(settings(on).getByRole('alert')).toBeVisible();
    }
    await colour.fill(tag);
    await saveOf(on, 'Site settings').click();
    await saved(on, 'Site settings');
    expect(await api.site.get(org.id)).toMatchObject({ ...cleared, primaryColor: tag });
    // The form now shows what is stored, and saving again changes nothing.
    await expect(settings(on).getByLabel('About')).toHaveValue('');

    await api.news.update(org.id, post.id, { title: 'Report', body: TEXT });
    await go(`/site/news/${post.id}`);
    await api.news.update(org.id, post.id, { body: 'Removed.' });
    const title = form(on, 'Edit post').getByLabel('Title');
    if (refused) {
      await title.fill('');
      await saveOf(on, 'Edit post').click();
      await expect(form(on, 'Edit post').getByRole('alert')).toBeVisible();
    }
    await title.fill(`Title ${tag}`);
    await saveOf(on, 'Edit post').click();
    await saved(on, 'Edit post');
    expect(await api.news.get(org.id, post.id)).toMatchObject({
      title: `Title ${tag}`,
      body: 'Removed.',
    });
  }
  await editOldPages(page, open, false);
  await editOldPages(page, open, true);
  await withoutScripts(browser, page, async (plain) => {
    const go = (path: string) => plain.goto(`/en/orgs/${org.id}${path}`);
    await editOldPages(plain, go, false);
    await editOldPages(plain, go, true);
  });

  // Publishing refreshes the page under the form, reached by a link here.
  await api.site.update(org.id, site);
  await open('/site/news');
  await page.getByRole('link', { name: 'Website' }).first().click();
  await expect(settings(page).getByLabel('About')).toHaveValue(TEXT);
  await api.site.update(org.id, cleared);
  await page.getByRole('button', { name: 'Publish website' }).click();
  await expect(page.getByText('Your website is published.')).toBeVisible();
  await settings(page).getByLabel('Main colour').fill('#333333');
  await saveOf(page, 'Site settings').click();
  await saved(page, 'Site settings');
  expect(await api.site.get(org.id)).toMatchObject({ ...cleared, primaryColor: '#333333' });
});

test('settings, unpublishing and deleting a post work without JavaScript', async ({
  page,
  browser,
}) => {
  const { owner, org } = await signedIn(page, 'nojs');
  await owner.api.site.update(org.id, { published: true, showPlayers: true });
  await owner.api.news.create(org.id, { title: 'Old post', body: 'Text' });

  await withoutScripts(browser, page, async (plain) => {
    const showPlayers = async () => (await owner.api.site.get(org.id)).showPlayers;
    const names = settings(plain).getByRole('checkbox', { name: 'Show player names' });
    const colour = settings(plain).getByLabel('Main colour');
    const save = settings(plain).getByRole('button', { name: 'Save changes' });
    await plain.goto(`/en/orgs/${org.id}/site`);
    await owner.api.site.update(org.id, { showPlayers: false });

    // The refused page is rendered again from fresh data.
    await colour.fill('bad');
    await save.click();
    await expect(colour).toHaveAttribute('aria-invalid', 'true');
    await expect(colour).toHaveValue('bad');
    await colour.fill('#123456');
    await settings(plain).getByLabel('Tagline').fill('No scripts');
    await save.click();
    await expect(settings(plain).getByRole('status')).toHaveText('Saved');
    expect(await owner.api.site.get(org.id)).toMatchObject({
      tagline: 'No scripts',
      primaryColor: '#123456',
      showPlayers: false,
    });
    await expect(names).not.toBeChecked();
    await names.check();
    await save.click();
    await expect(settings(plain).getByRole('status')).toHaveText('Saved');
    expect(await showPlayers()).toBe(true);

    await plain.getByRole('link', { name: 'Unpublish website' }).click();
    await plain.getByRole('button', { name: 'Yes, unpublish' }).click();
    await expect(plain).toHaveURL(`/en/orgs/${org.id}/site`);
    await expect(plain.getByText('Your website is not published.')).toBeVisible();
    expect((await owner.api.site.get(org.id)).published).toBe(false);

    await plain.goto(`/en/orgs/${org.id}/site/news`);
    await plain.getByRole('link', { name: 'Old post' }).click();
    await plain.getByRole('link', { name: 'Delete post' }).click();
    await plain.getByRole('button', { name: 'Yes, delete this post' }).click();
    await expect(plain).toHaveURL(`/en/orgs/${org.id}/site/news`);
    await expect(plain.getByText('No news posts yet.')).toBeVisible();
    expect(await owner.api.news.list(org.id)).toHaveLength(0);
  });
});
