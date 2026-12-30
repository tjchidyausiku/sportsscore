import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import type { Org } from '@ss/sdk';
import { embedSnippet, WIDGETS } from '../lib/embed';
import {
  clock,
  leagueWithOwner,
  login,
  rawRequest,
  run,
  scoreOnPhone,
  siteAddress,
  siteHost,
} from './helpers';
import { WEB_URL } from './servers.cjs';
import { get, league, publish, withoutScripts, type League } from './site-helpers';

const APP_HOST = new URL(WEB_URL).host;
const UNAVAILABLE = 'This widget is not available.';
const SCREENSHOTS = process.env.EMBED_SCREENSHOTS;

/** Someone else's website: another origin, on a port of its own. */
let host: http.Server;
let hostUrl: string;
let hostBody = '';

test.beforeAll(async () => {
  host = http.createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"></head><body>${hostBody}</body></html>`,
    );
  });
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
  hostUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}/`;
});
test.afterAll(async () => {
  host.closeAllConnections();
  await new Promise((resolve) => host.close(resolve));
});

/** Opens the other website with this in its body. */
async function openHost(page: Page, body: string) {
  hostBody = body;
  await page.goto(hostUrl);
}

const siteUrl = (org: Org) => siteAddress(org.slug, '');
const frame = (page: Page, title: string): FrameLocator => page.frameLocator(`[title="${title}"]`);
const heightOf = async (page: Page, title: string) =>
  (await page.locator(`iframe[title="${title}"]`).boundingBox())?.height;

/** How far the widget's own page can be scrolled, both ways; also what its box cuts off. */
const overflow = (widget: FrameLocator) =>
  widget.locator('html').evaluate((el) => {
    const { scrollWidth, clientWidth, scrollHeight, clientHeight } = el;
    const box = el.querySelector('body > div') ?? el;
    return [
      Math.max(scrollWidth - clientWidth, box.scrollWidth - box.clientWidth),
      scrollHeight - clientHeight,
    ];
  });

const NAMES = ['Dynamos FC', 'Highlanders FC', 'CAPS United', 'Ngezi Platinum Stars FC'];
const LONG = 'Longname'.repeat(8);

/** A published league with two results, a table and matches to come. */
async function published(tag: string): Promise<{ org: Org; l: League } & LeagueOwner> {
  const { owner, org } = await leagueWithOwner('emb', tag);
  await owner.api.site.update(org.id, { primaryColor: '#ffd200' });
  const l = await league(owner, org, NAMES, 'Premier League');
  await l.played(0, 1, -3, [3, 1]);
  await l.played(2, 3, -2, [2, 0]);
  await l.match(1, 2, 3);
  await l.match(3, 0, 4);
  await publish(owner, org);
  await l.tableReady();
  return { owner, org, l };
}
type LeagueOwner = Pick<Awaited<ReturnType<typeof leagueWithOwner>>, 'owner'>;

test('each widget shows its data inside an iframe on another site', async ({ page, browser }) => {
  const { owner, org, l } = await published('data');
  const { api } = owner;
  // Children and hidden players in a squad, a lineup and a match's events.
  const players: string[] = [];
  for (const [firstName, dateOfBirth] of [
    ['Childname', '2015-05-01'],
    ['Hiddenname', '1998-05-01'],
    ['Adultname', '1998-05-01'],
  ] as const) {
    const player = await api.players.create(org.id, {
      firstName,
      lastName: 'Moyo',
      dateOfBirth,
      gender: 'MALE',
    });
    if (firstName === 'Hiddenname') {
      await api.players.update(org.id, player.id, { hiddenFromPublic: true });
    }
    players.push(player.id);
  }
  await api.competitions.setSquad(
    org.id,
    l.season.id,
    l.teams[1]!.id,
    players.map((playerId) => ({ playerId })),
  );
  const done = await l.match(1, 3, -1);
  await api.fixtures.setLineup(
    org.id,
    done.id,
    l.teams[1]!.id,
    players.map((playerId) => ({ playerId, starter: true })),
  );
  for (const playerId of players) {
    await api.fixtures.addEvent(org.id, done.id, {
      type: 'goal',
      teamId: l.teams[1]!.id,
      playerId,
      clockMs: 60_000,
    });
  }
  await api.fixtures.setResult(org.id, done.id, { home: { score: 3 }, away: { score: 0 } });
  await api.site.update(org.id, { showPlayers: true });
  await l.tableReady();
  await page.waitForTimeout(1_100);

  const division = l.division.id;
  const expected: Record<(typeof WIDGETS)[number], (string | RegExp)[]> = {
    table: ['Premier League', 'Division One', ...NAMES],
    fixtures: ['Highlanders FC', 'CAPS United', '15:00', 'Premier League'],
    results: ['Highlanders FC', 'Dynamos FC', '3'],
    countdown: ['Highlanders FC', 'CAPS United', '15:00', /Days/],
    scoreboard: ['Latest result', 'Highlanders FC', 'Ngezi Platinum Stars FC', '3'],
  };
  await openHost(
    page,
    WIDGETS.map((widget) =>
      embedSnippet({ siteUrl: siteUrl(org), widget, division, title: widget }),
    ).join('\n'),
  );
  for (const widget of WIDGETS) {
    const inside = frame(page, widget);
    await page.locator(`iframe[title="${widget}"]`).scrollIntoViewIfNeeded();
    for (const text of expected[widget]) await expect(inside.locator('body')).toContainText(text);
    await expect(inside.locator('body')).toContainText('Powered by Sports Score');
    await expect(inside.locator('header')).toHaveCSS('background-color', 'rgb(255, 210, 0)');
    await expect(inside.locator('header')).toHaveCSS('color', 'rgb(0, 0, 0)');
    await expect(inside.getByRole('navigation')).toHaveCount(0);
    for (const link of await inside.getByRole('link').all()) {
      const [href, target, rel] = await Promise.all(
        ['href', 'target', 'rel'].map((name) => link.getAttribute(name)),
      );
      expect(href).toMatch(new RegExp(`^${siteUrl(org)}/`));
      expect([target, rel]).toEqual(['_blank', 'noopener']);
    }
    // No player is named, nor anywhere in what the browser was sent.
    for (const query of ['', `?division=${division}`, `?team=${l.teams[1]!.id}`]) {
      if (widget === 'table' && query.includes('team')) continue;
      const res = await get(org, `/embed/${widget}${query}`);
      expect(res.status, `${widget}${query}`).toBe(200);
      expect(res.body).not.toMatch(/Childname|Hiddenname|Adultname|Moyo|2015-05-01|1998-05-01/);
    }
  }

  // Parameters named like the parts of the internal address change nothing.
  const odd = await get(org, '/embed/fixtures?slug=other&widget=table&division[]=1');
  expect(odd.status).toBe(200);
  expect(odd.body).toContain(`Fixtures | ${org.name}`);

  // The match opens in a tab of its own, and the widget stays.
  const popup = page.waitForEvent('popup');
  await frame(page, 'fixtures')
    .getByRole('link', { name: /^Match details/ })
    .first()
    .click();
  await expect((await popup).getByRole('heading', { level: 1 })).toHaveText(
    'Highlanders FC v CAPS United',
  );
  await expect(frame(page, 'fixtures').locator('body')).toContainText('Highlanders FC');

  await withoutScripts(browser, async (plain) => {
    for (const widget of WIDGETS) {
      await plain.goto(siteAddress(org.slug, `/embed/${widget}`));
      await expect(plain.locator('body')).toContainText(
        widget === 'countdown' ? '15:00' : 'Highlanders FC',
      );
      await expect(plain.getByRole('timer')).toHaveCount(0);
    }
  });

  for (const width of [280, 300, 600]) {
    // The narrowest also with names that have no place to break.
    if (width === 280) {
      for (const team of l.teams)
        await api.teams.update(org.id, team.id, { name: LONG + team.name });
      await page.waitForTimeout(1_100);
    }
    if (width === 300) {
      for (const team of l.teams) await api.teams.update(org.id, team.id, { name: team.name });
      await page.waitForTimeout(1_100);
    }
    for (const widget of WIDGETS) {
      await page.setViewportSize({ width: width + 16, height: 700 });
      await openHost(page, embedSnippet({ siteUrl: siteUrl(org), widget, title: widget }));
      await expect(frame(page, widget).locator('body')).toContainText('Powered by');
      // The whole widget is in sight: nothing to scroll in either direction.
      await expect.poll(() => overflow(frame(page, widget)), widget).toEqual([0, 0]);
      if (SCREENSHOTS && width >= 300) {
        await page
          .locator('iframe')
          .screenshot({ path: `${SCREENSHOTS}/${widget}-${width}.png`, animations: 'disabled' });
      }
    }
  }
});

test('the iframe grows to fit', async ({ page }) => {
  const { owner, org, l } = await published('grow');
  // Wraps in a narrow widget whatever the font, and not in a wide one.
  await owner.api.teams.update(org.id, l.teams[1]!.id, { name: LONG + l.teams[1]!.name });
  const snippet = (title: string, widget: (typeof WIDGETS)[number]) =>
    embedSnippet({ siteUrl: siteUrl(org), widget, title });
  // Script first, iframes first, and the script more than once.
  const [frameA, script] = snippet('a', 'fixtures').split('\n') as [string, string];
  const frameB = snippet('b', 'countdown').split('\n')[0]!;
  const other = `<iframe title="other" src="${siteAddress(org.slug, '/embed/table')}" height="123" style="border:0"></iframe>`;
  await openHost(page, [script, frameA, frameB, other, script, script].join('\n'));
  const fits = async (title: string) => {
    const [, down] = await overflow(frame(page, title));
    return down === 0 && (await heightOf(page, title)) !== 400;
  };
  for (const title of ['a', 'b']) await expect.poll(() => fits(title), title).toBe(true);
  expect(await heightOf(page, 'a')).toBeGreaterThan(400);
  await expect(frame(page, 'a').locator('body')).toContainText(LONG);
  // An iframe that is not from a snippet is left alone.
  expect(await heightOf(page, 'other')).toBe(123);
  // It settles, and follows a change of width.
  const wide = await heightOf(page, 'a');
  await page.waitForTimeout(500);
  expect(await heightOf(page, 'a')).toBe(wide);
  await page.setViewportSize({ width: 296, height: 700 });
  await expect
    .poll(async () => (await heightOf(page, 'a')) !== wide && (await fits('a')))
    .toBe(true);
  expect(await page.evaluate(() => Object.keys(window).filter((k) => /sport/i.test(k)))).toEqual(
    [],
  );

  // A script that arrives late, once the widget has long reported its height.
  await openHost(page, frameA);
  await expect(frame(page, 'a').locator('body')).toContainText('Powered by');
  await page.waitForTimeout(500);
  expect(await heightOf(page, 'a')).toBe(400);
  await page.addScriptTag({ url: `${siteUrl(org)}/embed.js` });
  await expect.poll(() => fits('a')).toBe(true);
});

test('a message from another window changes nothing', async ({ page }) => {
  const { org } = await published('message');
  await openHost(
    page,
    `${embedSnippet({ siteUrl: siteUrl(org), widget: 'countdown', title: 'w' })}
     <iframe id="stranger" srcdoc="<p>stranger</p>"></iframe>`,
  );
  await expect.poll(() => heightOf(page, 'w')).not.toBe(400);
  const before = await heightOf(page, 'w');
  const message = { type: 'sportsscore:height', height: 777 };
  // From the page itself, from another iframe, and from the widget's window at another origin.
  await page.evaluate((data) => window.postMessage(data, '*'), message);
  const stranger = page.frameLocator('#stranger').locator('body');
  await stranger.evaluate((_el, data) => window.parent.postMessage(data, '*'), message);
  // Malformed ones, from the widget itself.
  const inside = frame(page, 'w').locator('body');
  await inside.evaluate(() => {
    for (const data of [
      null,
      'sportsscore:height',
      { type: 'sportsscore:height' },
      ...[NaN, Infinity, '777', null].map((height) => ({ type: 'sportsscore:height', height })),
    ]) {
      window.parent.postMessage(data, '*');
    }
  });
  await page.waitForTimeout(300);
  expect(await heightOf(page, 'w')).toBe(before);
  // The same message from the widget does count, within bounds.
  for (const [height, set] of [
    [777, 777],
    [1, 50],
    [99_999, 5000],
  ] as const) {
    await inside.evaluate((_el, data) => window.parent.postMessage(data, '*'), {
      ...message,
      height,
    });
    await expect.poll(() => heightOf(page, 'w')).toBe(set);
  }
  await page.locator('iframe[title="w"]').evaluate((el: HTMLIFrameElement) => {
    el.src = 'data:text/html,<p>elsewhere</p>';
  });
  await expect(inside).toHaveText('elsewhere');
  await inside.evaluate((_el, data) => window.parent.postMessage(data, '*'), message);
  await page.waitForTimeout(300);
  expect(await heightOf(page, 'w')).toBe(5000);
});

test('the countdown ticks, and after kickoff says the match has started', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (err) => errors.push(err.message));
  const { owner, org } = await leagueWithOwner('emb', 'count');
  const l = await league(owner, org, NAMES, 'Cup');
  const address = siteAddress(org.slug, '/embed/countdown');
  await publish(owner, org);

  await page.goto(address);
  await expect(page.locator('body')).toContainText('No matches are planned at the moment.');

  // Neither of the first two is going ahead.
  const [postponed, cancelled] = [await l.match(0, 1, 1), await l.match(0, 2, 2)];
  await owner.api.fixtures.update(org.id, postponed.id, { status: 'POSTPONED' });
  await owner.api.fixtures.update(org.id, cancelled.id, { status: 'CANCELLED' });
  const next = await l.match(2, 3, 3);
  await page.waitForTimeout(1_100);
  await page.clock.install();
  await page.goto(address);
  await expect(page.locator('body')).toContainText('CAPS United');
  await expect(page.locator('body')).not.toContainText('Dynamos FC');
  const timer = page.getByRole('timer');
  await expect(timer).toContainText(/[23]\s*Days/);
  const first = await timer.textContent();
  await expect.poll(() => timer.textContent()).not.toBe(first);
  // Nothing around it announces each second.
  await expect(
    page.locator('[aria-live]:has([role=timer]), [role=status]:has([role=timer])'),
  ).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('');

  const left = Date.parse(next.kickoffAt) - (await page.evaluate(() => Date.now()));
  await page.clock.fastForward(left - 5_000);
  await expect(timer).toContainText(/0\s*Days\s*0\s*Hours\s*0\s*Minutes\s*[0-5]\s*Seconds/);
  await page.clock.fastForward(6_000);
  await expect(page.getByRole('status')).toHaveText('The match has started');
  // Nothing else is left where the numbers were.
  await expect(page.getByRole('status').locator('..')).toHaveText('The match has started');
  await expect(timer).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a match live since before midnight stays on the scoreboard', async ({ browser }) => {
  const { owner, org, l } = await published('midnight');
  // Yesterday, but less than a day ago whatever the time is now.
  const late = await l.match(0, 2, -1, '23:59');
  await scoreOnPhone(owner, org, late.id, 'phone-1', [clock(2, 40)]);
  await withoutScripts(browser, async (plain) => {
    await expect
      .poll(async () => {
        await plain.goto(siteAddress(org.slug, '/embed/scoreboard'));
        return plain.getByRole('heading', { level: 1 }).textContent();
      })
      .toBe('Live now');
    await expect(plain.getByRole('listitem')).toHaveCount(1);
    await expect(plain.getByRole('listitem')).toContainText(
      /Dynamos FC\s*0\s*CU\s*CAPS United\s*0/,
    );
    await expect(plain.getByText('Live, 2nd half', { exact: true })).toBeVisible();
  });
});

test('an unknown widget, a foreign division or an unpublished site shows a short unavailable message', async ({
  browser,
}) => {
  const { owner, org, l } = await published('missing');
  const { owner: stranger, org: foreign } = await leagueWithOwner('emb', 'foreign');
  const theirs = await league(stranger, foreign, ['Secret A', 'Secret B'], 'Secret Cup');
  await publish(stranger, foreign);
  const gone = l.teams[3]!.id;
  await owner.api.teams.archive(org.id, gone);
  const { org: hidden } = await leagueWithOwner('emb', 'unpublished');

  const d = l.division.id;
  const bodies = new Set<string>();
  for (const [slug, path] of [
    [org.slug, '/embed/nope'],
    [org.slug, '/embed/table/x'],
    [org.slug, `/embed/${org.slug}/table`],
    [org.slug, `/embed/table?division=${theirs.division.id}`],
    [org.slug, `/embed/fixtures?team=${gone}`],
    [org.slug, '/embed/table?division=%00'],
    [org.slug, '/embed/table?division='],
    [org.slug, `/embed/table?division=${d}&team=${l.teams[0]!.id}`],
    [org.slug, `/embed/table?division=${d}&division=${d}`],
    [org.slug, `/embed/fixtures?team=${theirs.teams[0]!.id}`],
    [org.slug, `/embed/countdown?team=${l.teams[0]!.id}&team=x`],
    [hidden.slug, '/embed/table'],
    [`nobody-${run}`, '/embed/fixtures'],
  ] as const) {
    const res = await rawRequest(siteHost(slug), path);
    expect(res.status, path).toBe(404);
    expect(res.headers['content-security-policy'], path).toBe('frame-ancestors *');
    expect(res.headers['x-robots-tag'], path).toBe('noindex');
    bodies.add(res.body);
  }
  expect(bodies.size).toBe(1);

  await withoutScripts(browser, async (plain) => {
    await openHost(
      plain,
      embedSnippet({ siteUrl: siteUrl(hidden), widget: 'table', title: 'gone' }),
    );
    await expect(frame(plain, 'gone').locator('body')).toHaveText(UNAVAILABLE);
    if (SCREENSHOTS) {
      await plain.setViewportSize({ width: 316, height: 700 });
      await plain.locator('iframe').screenshot({ path: `${SCREENSHOTS}/unavailable-300.png` });
    }
  });

  // An unpublished site's widgets stop as well.
  expect((await get(org, '/embed/fixtures')).status).toBe(200);
  await owner.api.site.update(org.id, { published: false });
  await expect.poll(async () => (await get(org, '/embed/fixtures')).body).toBe([...bodies][0]);
});

test('widgets may be framed anywhere, all other pages nowhere', async () => {
  const { owner, org } = await leagueWithOwner('emb', 'headers');
  await publish(owner, org);
  const site = siteHost(org.slug);
  for (const [address, path, status, anywhere] of [
    ...WIDGETS.map((widget) => [site, `/embed/${widget}`, 200, true] as const),
    [site, '/embed/nope', 404, true],
    [site, '/', 200, false],
    [site, '/fixtures', 200, false],
    [site, '/embed', 404, false],
    [site, '/EMBED/table', 404, false],
    [site, '/%65mbed/table', 404, false],
    [APP_HOST, '/embed', 404, false],
    [APP_HOST, '/embed/table', 404, false],
    [APP_HOST, `/embed/${org.slug}/table`, 404, false],
    [APP_HOST, '/en/login', 200, false],
  ] as const) {
    const { status: actual, headers } = await rawRequest(address, path);
    const what = `${address}${path}`;
    expect(actual, what).toBe(status);
    expect(headers['content-security-policy'], what).toBe(
      anywhere ? 'frame-ancestors *' : "frame-ancestors 'none'",
    );
    expect(headers['x-robots-tag'], what).toBe(anywhere ? 'noindex' : undefined);
    expect(headers['x-content-type-options'], what).toBe('nosniff');
    expect(headers['x-frame-options'], what).toBeUndefined();
  }
  const script = await rawRequest(site, '/embed.js');
  expect(script.status).toBe(200);
  expect(script.headers['content-type']).toMatch(/^(application|text)\/javascript/);
  expect(script.headers['cache-control']).toBe('public, max-age=3600');
  expect(script.headers['x-content-type-options']).toBe('nosniff');
});

test('an admin picks a widget and division and copies working code', async ({ page, browser }) => {
  const { owner, org, l } = await published('builder');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB_URL });
  await login(page, owner.email);
  await page.goto(`/en/orgs/${org.id}/site`);
  await page.getByRole('link', { name: 'Get widgets' }).click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Widgets');

  const preview = page.frameLocator('iframe[data-sportsscore]');
  await expect(preview.locator('body')).toContainText('Division One');
  await page.getByRole('combobox', { name: 'Widget' }).selectOption({ label: 'Fixtures' });
  await page.getByRole('combobox', { name: 'Division' }).selectOption({ label: 'Division One' });
  await page.getByRole('combobox', { name: 'Team' }).selectOption({ label: 'Dynamos FC' });
  await expect(preview.getByRole('listitem')).toHaveCount(1);
  await expect(preview.locator('main')).toContainText('Dynamos FC · Premier League · Division One');
  await expect.poll(() => overflow(preview)).toEqual([0, 0]);
  await page.getByRole('button', { name: 'Copy code' }).click();
  await expect(page.getByRole('status')).toHaveText('Copied');
  const code = await page.evaluate(() => navigator.clipboard.readText());
  expect(code).toBe(await page.getByRole('textbox', { name: 'Code' }).inputValue());
  if (SCREENSHOTS) {
    for (const width of [360, 1280]) {
      // Tall enough for the preview: a frame out of sight is not painted.
      await page.setViewportSize({ width, height: 1600 });
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SCREENSHOTS}/admin-${width}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);

  // Another choice is another code, not copied yet. A table has no team.
  await page.getByRole('combobox', { name: 'Widget' }).selectOption({ label: 'League table' });
  await expect(page.getByRole('status')).toHaveText('');
  await expect(page.getByRole('combobox', { name: 'Team' })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Code' })).toHaveValue(
    new RegExp(`/embed/table\\?division=${l.division.id}"`),
  );
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('no')) },
    });
  });
  await page.getByRole('button', { name: 'Copy code' }).click();
  await expect(page.getByRole('status')).toContainText('could not be copied');

  await openHost(page, code);
  await expect(page.frameLocator('iframe').locator('body')).toContainText(
    'Ngezi Platinum Stars FC',
  );

  // Without JavaScript the form still gives the code.
  const context = await browser.newContext({
    baseURL: WEB_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    const plain = await context.newPage();
    await plain.goto(`/en/orgs/${org.id}/site/widgets`);
    await plain
      .getByRole('combobox', { name: 'Widget' })
      .selectOption({ label: 'Countdown to the next match' });
    await plain.getByRole('combobox', { name: 'Division' }).selectOption({ label: 'Division One' });
    await plain.getByRole('button', { name: 'Show code' }).click();
    await expect(plain.getByRole('textbox', { name: 'Code' })).toHaveValue(
      new RegExp(`/embed/countdown\\?division=${l.division.id}"`),
    );
    await expect(plain.getByRole('combobox', { name: 'Widget' })).toHaveValue('countdown');
    await expect(plain.getByRole('button', { name: 'Copy code' })).toHaveCount(0);
    await plain.goto(`/en/orgs/${org.id}/site/widgets?widget=nope&division=x&team=a&team=b`);
    await expect(plain.getByRole('combobox', { name: 'Widget' })).toHaveValue('table');

    await owner.api.site.update(org.id, { published: false });
    await plain.goto(`/en/orgs/${org.id}/site/widgets`);
    await expect(
      plain.getByText('Widgets only work once your website is published.'),
    ).toBeVisible();
    await expect(plain.getByRole('textbox', { name: 'Code' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
