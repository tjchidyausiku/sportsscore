import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Org } from '@ss/sdk';
import { leagueWithOwner, login, rawRequest, run, siteAddress, siteHost } from './helpers';
import { API_URL, SERVER_ENV, WEB_URL } from './servers.cjs';
import { expectNoSidewaysScroll, league, picture, PNG, publish, section } from './site-helpers';

const APP_HOST = new URL(WEB_URL).host;
/** Of the build under test: Next only knows /_next/data/ paths that name it. */
const BUILD_ID = readFileSync(`${SERVER_ENV.NEXT_DIST_DIR}/BUILD_ID`, 'utf8').trim();

test('a published site shows its name, logo, colours, next and latest matches, table and news', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('pub', 'full');
  const names = [
    'Dynamos FC',
    'Highlanders FC',
    'CAPS United',
    'Ngezi Platinum',
    'Chicken Inn',
    'FC Platinum',
  ];
  const { teams, match, played, tableReady } = await league(owner, org, names, 'Premier League');
  await owner.api.teams.setLogo(org.id, teams[0]!.id, PNG, 'image/png');
  for (let i = 0; i < 6; i++) await played(i, (i + 1) % 6, i - 20, [i === 5 ? 7 : 2, 1]);
  await match(0, 1, 0, '00:00');
  const postponed = await match(2, 3, 2);
  await owner.api.fixtures.update(org.id, postponed.id, { status: 'POSTPONED' });
  for (const days of [3, 4, 5]) await match(4, 5, days);
  await match(1, 3, 6);
  await owner.api.site.setLogo(org.id, PNG, 'image/png');
  await owner.api.site.update(org.id, {
    published: true,
    primaryColor: '#fde047',
    tagline: 'Football <b>for</b> everyone',
    about: 'Founded in 1980.\nPlayed in Harare.',
    contactEmail: 'info+site@example.com',
    contactPhone: '+263 77 000 0000',
    facebookUrl: 'https://facebook.com/example',
  });
  for (let i = 1; i <= 4; i++) {
    const { id } = await owner.api.news.create(org.id, {
      title: `Story ${i}`,
      body: `Text of <i>story</i> ${i}`,
    });
    await owner.api.news.update(org.id, id, { published: true });
  }
  await owner.api.news.create(org.id, { title: 'A draft', body: 'Secret' });
  await tableReady();

  const requests: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).host));
  const res = await page.goto(siteAddress(org.slug));
  expect(res?.status()).toBe(200);
  await expect(page).toHaveTitle(org.name);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(org.name);

  const banner = page.getByRole('banner');
  await expect(banner).toContainText('Football <b>for</b> everyone');
  await expect(banner).toHaveCSS('background-color', 'rgb(253, 224, 71)');
  await expect(banner).toHaveCSS('color', 'rgb(0, 0, 0)');
  const logo = banner.locator('img');
  await expect(logo).toHaveAttribute('src', /^\/media\/[0-9a-f-]{36}\.webp$/);
  await expect.poll(() => logo.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
  await expect(page.getByRole('navigation').getByRole('link')).toHaveText([
    'Fixtures',
    'Results',
    'Tables',
    'Teams',
    'News',
  ]);

  const next = section(page, 'Next matches').getByRole('listitem');
  await expect(next).toHaveCount(5);
  await expect(next.nth(0)).toContainText('Awaiting result');
  await expect(next.nth(0)).toContainText('00:00');
  await expect(next.nth(0)).toContainText('Dynamos FC');
  await expect(next.nth(1)).toContainText('Postponed');
  await expect(next.nth(2)).toContainText('15:00');
  await expect(next.nth(2)).toContainText('Premier League · Division One');
  await expect(next.nth(2)).not.toContainText(/Awaiting|Scheduled/);

  const latest = section(page, 'Latest results').getByRole('listitem');
  await expect(latest).toHaveCount(5);
  await expect(latest.nth(0)).toContainText(/FC Platinum\s*7.*Dynamos FC\s*1/);
  await expect(section(page, 'Latest results')).not.toContainText('Completed');

  const table = page.getByRole('table', {
    name: 'Premier League, This season, Division One: Overall',
  });
  await expect(table.getByRole('columnheader')).toHaveText(['Pos', 'Team', 'Played', 'Points']);
  await expect(table.getByRole('row')).toHaveCount(6);
  await expect(table.getByRole('row').nth(1)).toContainText('1FPFC Platinum23');

  const news = section(page, 'News').getByRole('listitem');
  await expect(news).toHaveCount(3);
  await expect(news.nth(0)).toContainText('Story 4');
  await expect(news.nth(0)).toContainText('Text of <i>story</i> 4');
  await expect(page.locator('body')).not.toContainText('A draft');

  await expect(section(page, 'About')).toContainText('Founded in 1980.');
  const contact = section(page, 'Contact');
  await expect(contact.getByRole('link', { name: 'info+site@example.com' })).toHaveAttribute(
    'href',
    'mailto:info%2Bsite@example.com',
  );
  await expect(contact.getByRole('link', { name: '+263 77 000 0000' })).toHaveAttribute(
    'href',
    'tel:+263770000000',
  );
  await expect(contact.getByRole('link', { name: 'Facebook' })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await expect(contact.getByRole('link')).toHaveCount(3);

  // Everything comes from the site's own address, and nothing gives the token away.
  expect(new Set(requests)).toEqual(new Set([siteHost(org.slug)]));
  expect(await page.content()).not.toContain(SERVER_ENV.INTERNAL_API_TOKEN);
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoSidewaysScroll(page);
  for (const name of ['Pos', 'Team', 'Played', 'Points']) {
    const box = await table.getByRole('columnheader', { name }).boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  }
  await picture(page, 'full');
});

test('an unpublished or unknown address shows a plain not-found page with status 404', async ({
  page,
}) => {
  const { owner, org } = await leagueWithOwner('pub', 'hidden');
  const unknown = await rawRequest(siteHost(`nobody-${run}`), '/');
  const unpublished = await rawRequest(siteHost(org.slug), '/');
  expect(unknown.status).toBe(404);
  // Nothing tells the two apart.
  expect({ ...unpublished, headers: { ...unpublished.headers, date: '' } }).toEqual({
    ...unknown,
    headers: { ...unknown.headers, date: '' },
  });
  for (const host of [`www.${APP_HOST}`, `a.b.${APP_HOST}`, `xn--a.${APP_HOST}`]) {
    expect((await rawRequest(host, '/en/login')).body, host).toBe(unknown.body);
  }

  const res = await page.goto(siteAddress(org.slug));
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading')).toHaveText('Page not found');
  await expect(page.locator('body')).not.toContainText(org.name);

  await publish(owner, org);
  await expect
    .poll(async () => (await rawRequest(siteHost(org.slug.toUpperCase()), '/')).status)
    .toBe(200);
  // Unpublished again: gone once the answer is a second old, for the page and its data alike.
  await owner.api.site.update(org.id, { published: false });
  await page.waitForTimeout(1_100);
  const gone = await rawRequest(siteHost(org.slug), '/', { headers: { rsc: '1' } });
  expect(gone.status).toBe(404);
  expect(gone.body).not.toContain(org.name);
});

test('an unknown page of a site is a 404 that can be read without JavaScript', async ({
  browser,
}) => {
  const { owner, org } = await leagueWithOwner('pub', 'plain');
  await publish(owner, org);
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    for (const path of ['/nope', '/calendar.old', '/not-found', '/site', '/embed']) {
      const res = await page.goto(siteAddress(org.slug, path));
      expect(res?.status(), path).toBe(404);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
      await expect(page).toHaveTitle(`Page not found | ${org.name}`);
      await expect(page.getByRole('banner')).toContainText(org.name);
    }
    await page.getByRole('link', { name: 'Go to the home page' }).click();
    await expect(page).toHaveURL(siteAddress(org.slug));
    await expect(page.getByRole('main')).toContainText('will appear here');
  } finally {
    await context.close();
  }
});

test('the dashboard and session routes do not exist on a site address', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pub', 'nodash');
  await publish(owner, org);
  const host = siteHost(org.slug);
  for (const path of [
    '/en/dashboard',
    '/en/login',
    '/en',
    `/en/orgs/${org.id}`,
    '/api/session/login',
    '/api/session/logout',
    '/media/dashboard',
    `/media/orgs/${org.id}`,
  ]) {
    const res = await rawRequest(host, path);
    expect(res.status, path).toBe(404);
    expect(res.headers.location, path).toBeUndefined();
    expect(res.body, path).not.toContain('Log in');
  }
  // Next renders some pages below /_next/ too, when asked as its own router asks.
  const variants: Record<string, string>[] = [
    {},
    { rsc: '1' },
    { rsc: '1', 'next-router-prefetch': '1' },
  ];
  for (const path of ['/_next/login', '/_next/dashboard', '/_next/orgs', '/_next/x', '/_next']) {
    for (const headers of variants) {
      const res = await rawRequest(host, path, { headers });
      const what = `${path} ${JSON.stringify(headers)}`;
      expect(res.status, what).toBe(404);
      expect(res.body, what).not.toMatch(/\blocale\b|Log in/);
    }
  }

  // Only reading: Next runs a server action posted to any page address.
  for (const path of ['/', '/api/session/login', '/en/login', '/_next/x', '/media/x', '/embed/x']) {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const res = await rawRequest(host, path, {
        method,
        headers: { 'next-action': '0'.repeat(42), 'content-type': 'text/plain' },
        body: '[]',
      });
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.allow).toBe('GET, HEAD');
    }
  }
  const head = await rawRequest(host, '/', { method: 'HEAD' });
  expect([head.status, head.body]).toEqual([200, '']);

  // A session cookie sent there is neither used, refreshed nor cleared.
  await login(page, owner.email);
  const cookies = await page.context().cookies(WEB_URL);
  const refresh = cookies.find((c) => c.name === 'ss_rt');
  expect(refresh).toBeDefined();
  expect(cookies.every((c) => c.domain === 'localhost')).toBe(true);
  const res = await rawRequest(host, '/', {
    headers: { cookie: `ss_at=expired; ss_rt=${refresh!.value}` },
  });
  expect(res.status).toBe(200);
  expect(res.headers['set-cookie']).toBeUndefined();
  // Not refreshed: the token was not rotated, so it still works.
  await page.context().clearCookies({ name: 'ss_at' });
  await page.goto('/en/dashboard');
  await expect(page).toHaveURL(/\/en\/dashboard$/);
});

test("Next's data and image routes do not exist, on any address", async () => {
  const { owner, org } = await leagueWithOwner('pub', 'nextown');
  const { logoUrl } = await owner.api.site.setLogo(org.id, PNG, 'image/png');
  await publish(owner, org);
  const site = siteHost(org.slug);
  expect((await rawRequest(site, logoUrl!)).status).toBe(200);
  const image = `/_next/image?url=${encodeURIComponent(logoUrl!)}&w=640&q=75`;
  for (const build of [BUILD_ID, 'x']) {
    for (const page of ['index', 'fixtures', 'embed/table', 'embed/fixtures', 'embed/nope']) {
      const path = `/_next/data/${build}/${page}.json`;
      const res = await rawRequest(site, path);
      expect(res.status, path).toBe(404);
      expect(res.headers['content-security-policy'], path).toBe("frame-ancestors 'none'");
      expect(res.body, path).not.toContain(org.name);
    }
    expect((await rawRequest(APP_HOST, `/_next/data/${build}/en/login.json`)).status).toBe(404);
  }
  // The optimiser would keep its own copy of a removed logo.
  for (const host of [site, APP_HOST]) {
    for (const path of [image, '/_next/image']) {
      expect((await rawRequest(host, path)).status, `${host}${path}`).toBe(404);
    }
  }
});

test('/site/<slug> and /embed/<slug> on the main address are 404', async () => {
  const { owner, org } = await leagueWithOwner('pub', 'direct');
  const { owner: otherOwner, org: other } = await leagueWithOwner('pub', 'other');
  await Promise.all([publish(owner, org), publish(otherOwner, other)]);
  const spellings = [
    `/site/${org.slug}`,
    `/embed/${org.slug}`,
    `/embed/${org.slug}/table`,
    `/site/${org.slug}/calendar.ics`,
    `/SITE/${org.slug}`,
    `/%73ite/${org.slug}`,
    `/%2573ite/${org.slug}`,
    `/site%2F${org.slug}`,
    `/%2Fsite/${org.slug}`,
    `/en/site/${org.slug}`,
    `/en/embed/${org.slug}`,
    `/x/../site/${org.slug}`,
    `/_next/../site/${org.slug}`,
    `/_next/%2e%2e/site/${org.slug}`,
    `/_next/static/../../site/${org.slug}`,
    `/_next/data/${BUILD_ID}/site/${org.slug}.json`,
    `/_next/data/x/site/${org.slug}.json`,
    `//site//${org.slug}`,
    `/\\site\\${org.slug}`,
    `/site/${org.slug}/`,
    `/fr/site/${org.slug}`,
  ];
  const variants: Record<string, string>[] = [
    {},
    { rsc: '1' },
    { rsc: '1', 'next-router-prefetch': '1' },
    { 'x-forwarded-host': siteHost(org.slug) },
    { 'x-middleware-subrequest': 'middleware:middleware:middleware:middleware:middleware' },
    { 'x-nextjs-data': '1' },
  ];
  for (const path of spellings) {
    for (const headers of variants) {
      const what = `${path} ${JSON.stringify(headers)}`;
      let res = await rawRequest(APP_HOST, path, { headers });
      for (let hops = 0; [307, 308].includes(res.status) && hops < 3; hops++) {
        expect(res.headers.location, what).toMatch(/^\/[^/]/);
        res = await rawRequest(APP_HOST, res.headers.location!, { headers });
      }
      expect(res.status, what).toBe(404);
      expect(res.body, what).not.toContain(org.name);
    }
  }

  // On a site's address the same paths never lead to another site.
  for (const path of spellings) {
    for (const headers of [...variants, { 'x-forwarded-host': siteHost(org.slug) }]) {
      const what = `on another site: ${path} ${JSON.stringify(headers)}`;
      let res = await rawRequest(siteHost(other.slug), path, { headers });
      for (let hops = 0; [307, 308].includes(res.status) && hops < 3; hops++) {
        expect(res.headers.location, what).toMatch(/^\/[^/]/);
        res = await rawRequest(siteHost(other.slug), res.headers.location!, { headers });
      }
      expect(res.status, what).toBe(404);
      expect(res.body, what).not.toContain(org.name);
    }
  }
  // Nor does a forwarded host, on the home page.
  const home = await rawRequest(siteHost(other.slug), '/', {
    headers: { 'x-forwarded-host': siteHost(org.slug) },
  });
  expect(home.body).toContain(other.name);
  expect(home.body).not.toContain(org.name);
});

test('the main address keeps its redirects, and files and route handlers skip them', async () => {
  const get = (path: string) => rawRequest(APP_HOST, path);
  for (const [path, location] of [
    ['/', '/en'],
    ['/en', '/en/login'],
    ['/dashboard', '/en/dashboard'],
    ['/fr/orgs', '/en/orgs'],
    ['/en/dashboard', '/en/login'],
    ['/api', '/en/api'],
  ] as const) {
    const res = await get(path);
    expect([path, res.status, res.headers.location]).toEqual([path, 307, location]);
  }
  for (const path of ['/favicon.ico', '/en/a.b', '/calendar.ics', '/api/nope']) {
    const res = await get(path);
    expect([path, res.status, res.headers.location]).toEqual([path, 404, undefined]);
  }
  expect((await get('/en/login')).status).toBe(200);
});

test('every page forbids framing and guessing its type', async () => {
  const { owner, org } = await leagueWithOwner('pub', 'headers');
  await publish(owner, org);
  const site = siteHost(org.slug);
  for (const [host, path, status] of [
    [site, '/', 200],
    [site, '/nope', 404],
    [site, '/EMBED/x', 404],
    [site, '/embed', 404],
    [site, '/media/x', 404],
    [siteHost(`nobody-${run}`), '/', 404],
    [`www.${APP_HOST}`, '/', 404],
    [APP_HOST, '/en/login', 200],
    [APP_HOST, '/en/nope', 404],
    [APP_HOST, `/site/${org.slug}`, 404],
    [APP_HOST, '/', 307],
  ] as const) {
    const { headers, status: actual } = await rawRequest(host, path);
    const what = `${host}${path}`;
    expect(actual, what).toBe(status);
    expect(headers['content-security-policy'], what).toBe("frame-ancestors 'none'");
    expect(headers['x-content-type-options'], what).toBe('nosniff');
  }
  const refused = await rawRequest(site, '/', { method: 'POST' });
  expect(refused.headers['content-security-policy']).toBe("frame-ancestors 'none'");
  // Widgets get their own rule.
  const widget = await rawRequest(site, '/embed/table');
  expect(widget.headers['content-security-policy']).toBe('frame-ancestors *');
  expect(widget.headers['x-content-type-options']).toBe('nosniff');
});

test('a new site with no competitions reads sensibly', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pub', 'new');
  await publish(owner, org);
  await page.goto(siteAddress(org.slug));
  await expect(page.getByRole('main')).toHaveText(
    `${org.name}Fixtures, results and tables will appear here once they are ready.`,
  );
  await expect(page.getByRole('heading')).toHaveCount(1);
  const banner = page.getByRole('banner');
  await expect(banner).toHaveCSS('background-color', 'rgb(4, 120, 87)');
  await expect(banner.locator('img')).toHaveCount(0);
  await picture(page, 'new');
});

test('a season without a table or results leaves those parts out', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pub', 'early');
  const { match } = await league(owner, org, ['One', 'Two'], 'Cup');
  await match(0, 1, 3);
  await publish(owner, org);
  await page.goto(siteAddress(org.slug));
  await expect(section(page, 'Next matches').getByRole('listitem')).toHaveCount(1);
  await expect(section(page, 'Latest results')).toHaveCount(0);
  await expect(section(page, 'News')).toHaveCount(0);
  await expect(page.getByText('No teams are entered')).toHaveCount(0);
  await expect(page.getByText('will appear here')).toHaveCount(0);
});

test('has no sideways scroll at 360 px', async ({ page }) => {
  const { owner, org } = await leagueWithOwner('pub', 'long');
  const names = [
    'Bulawayo Metropolitan Province Combined Old Boys Association Football Club',
    `Llanfair${'pwllgwyngyll'.repeat(5)}`,
    '</script><script>alert(1)</script>',
    'FC',
  ];
  const { played, match, tableReady } = await league(owner, org, names, 'Competition'.repeat(8));
  await played(0, 1, -2, [12345, 99999]);
  await match(1, 0, 2);
  await match(2, 3, 3);
  await owner.api.site.update(org.id, {
    published: true,
    primaryColor: '#111827',
    tagline: 'T'.repeat(160),
    about: 'A'.repeat(500),
    contactEmail: `${'e'.repeat(60)}@example.com`,
    contactPhone: '0771 234 567 or 0772 345 678 (evenings)',
  });
  const post = await owner.api.news.create(org.id, {
    title: 'N'.repeat(160),
    body: 'B'.repeat(900),
  });
  await owner.api.news.update(org.id, post.id, { published: true });
  await tableReady();

  page.on('dialog', () => expect(true, 'a script ran').toBe(false));
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(siteAddress(org.slug));
  await expect(page.getByRole('table')).toBeVisible();
  await expect(section(page, 'Next matches')).toContainText(names[2]!);
  await expectNoSidewaysScroll(page);
  const points = await page.getByRole('columnheader', { name: 'Points' }).boundingBox();
  expect(points!.x + points!.width).toBeLessThanOrEqual(360);
  await picture(page, 'long');
});

test('a deployed web server does not start with settings meant for this machine', async () => {
  const start = (settings: Record<string, string>) =>
    new Promise<{ code: number | null; log: string }>((resolve) => {
      const web = spawn(
        process.execPath,
        ['node_modules/next/dist/bin/next', 'start', '-p', '3102'],
        {
          env: {
            ...process.env,
            ...SERVER_ENV,
            WEB_ORIGIN: 'https://app.example.com',
            ...settings,
          },
          stdio: 'pipe',
          timeout: 20_000,
        },
      );
      let log = '';
      const collect = (chunk: Buffer) => {
        log += chunk.toString();
        if (log.includes('WARNING')) web.kill();
      };
      web.stdout.on('data', collect);
      web.stderr.on('data', collect);
      web.once('exit', (code) => resolve({ code, log }));
    });
  const noDomain = await start({ SITE_DOMAIN: '' });
  expect(noDomain.code).toBe(1);
  expect(noDomain.log).toContain('SITE_DOMAIN must be set');
  const example = await start({ INTERNAL_API_TOKEN: 'dev-internal-api-token-change-me-00000' });
  expect(example.code).toBe(1);
  expect(example.log).toContain('INTERNAL_API_TOKEN: the value in .env.example is public');
  expect((await start({ INTERNAL_API_TOKEN: '' })).log.match(/WARNING/g)).toHaveLength(1);
});

test.describe('with an API in trouble', () => {
  const PORT = '3101';
  let proxy: http.Server;
  let web: ChildProcess;
  let log = '';
  let asked: string[] = [];
  /** Answers instead of the API, or null to pass the request on. */
  let trouble: (path: string) => number | null = () => null;

  /** A second web server whose API is a proxy in front of the real one. */
  test.beforeAll(async () => {
    proxy = http.createServer((req, res) => {
      const path = req.url ?? '';
      asked.push(path);
      const status = trouble(path);
      if (status !== null) return void res.writeHead(status).end('{}');
      const headers: Record<string, string> = {};
      for (const name of ['x-internal-token', 'authorization']) {
        const value = req.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      fetch(API_URL + path, { headers })
        .then(async (r) => res.writeHead(r.status).end(await r.text()))
        .catch(() => res.writeHead(502).end());
    });
    await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
    const { port } = proxy.address() as { port: number };
    // Node itself, not a shell or pnpm around it, so that kill() reaches the server.
    web = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', PORT], {
      env: { ...process.env, ...SERVER_ENV, API_URL: `http://127.0.0.1:${port}` },
      stdio: 'pipe',
    });
    const collect = (chunk: Buffer) => (log += chunk.toString());
    web.stdout?.on('data', collect);
    web.stderr?.on('data', collect);
    await expect
      .poll(
        () =>
          rawRequest(`localhost:${PORT}`, '/en/login', { port: PORT }).then(
            (r) => r.status,
            () => 0,
          ),
        { timeout: 30_000 },
      )
      .toBe(200);
  });
  test.afterAll(async () => {
    const stopped = new Promise((done) => web.once('exit', done));
    web.kill();
    await stopped;
    proxy.closeAllConnections();
    await new Promise((done) => proxy.close(done));
  });
  test.beforeEach(() => {
    trouble = () => null;
    asked = [];
    log = '';
  });

  // The second server's own SITE_DOMAIN is the first one's: ports are ignored.
  const open = (org: Org, path = '/') => rawRequest(siteHost(org.slug), path, { port: PORT });

  test('one part that fails is left out and logged', async () => {
    const { owner, org } = await leagueWithOwner('pub', 'partial');
    const { match } = await league(owner, org, ['One', 'Two'], 'Cup');
    await match(0, 1, 3);
    await publish(owner, org);
    trouble = (path) => (/\/(news|competitions)/.test(path) ? 500 : null);
    const res = await open(org);
    expect(res.status).toBe(200);
    expect(res.body).toContain('Next matches');
    expect(res.body).not.toContain('will appear here');
    expect(log).toContain(`${org.slug}: news left out`);
    expect(log).toContain(`${org.slug}: table left out`);
    // Middleware and the page share one answer.
    expect(asked.filter((path) => path.endsWith(`/sites/${org.slug}`))).toHaveLength(1);
  });

  test('without any content it says the page is incomplete, not that there is none', async () => {
    const { owner, org } = await leagueWithOwner('pub', 'allfail');
    await publish(owner, org);
    trouble = (path) => (path.endsWith(`/sites/${org.slug}`) ? null : 500);
    const res = await open(org);
    expect(res.status).toBe(200);
    expect(res.body).toContain('load this page fully');
    expect(res.body).not.toContain('will appear here');
  });

  test('an API that is down gives a plain error page with a 5xx status', async () => {
    const { owner, org } = await leagueWithOwner('pub', 'down');
    await publish(owner, org);
    trouble = () => 500;
    const res = await open(org);
    expect(res.status).toBe(503);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toContain('This website is not available right now');
    // Not remembered.
    trouble = () => null;
    expect((await open(org)).status).toBe(200);
  });

  test('a team, match or post that cannot be looked up is unavailable, not missing', async () => {
    const { owner, org } = await leagueWithOwner('pub', 'itemdown');
    const { teams, match } = await league(owner, org, ['One', 'Two'], 'Cup');
    const { id } = await match(0, 1, 3);
    await publish(owner, org);
    const paths = [`/teams/${teams[0]!.id}`, `/matches/${id}`, '/news/a-post'];
    trouble = (path) => (/\/(teams|fixtures|news)\//.test(path) ? 500 : null);
    for (const path of paths) {
      const res = await open(org, path);
      expect(res.status, path).toBe(503);
      expect(res.body).toContain('This website is not available right now');
    }
    trouble = () => null;
    asked = [];
    expect((await open(org, paths[1])).status).toBe(200);
    // The page and its metadata reuse the answer that middleware got.
    expect(asked.filter((path) => path.endsWith(`/fixtures/${id}`))).toHaveLength(1);
  });

  test('a filter that could not be checked is said to be incomplete', async () => {
    const { owner, org } = await leagueWithOwner('pub', 'nofilter');
    const { teams, division, match } = await league(owner, org, ['One', 'Two'], 'Cup');
    await match(0, 1, 3);
    await publish(owner, org);
    for (const [list, query] of [
      ['competitions', `divisionId=${division.id}`],
      ['teams', `teamId=${teams[0]!.id}`],
    ] as const) {
      trouble = (path) => (path.endsWith(`/${list}`) ? 500 : null);
      const right = await open(org, `/fixtures?${query}`);
      expect(right.status, list).toBe(200);
      expect(right.body, list).toContain('load this page fully');
      expect(right.body, list).toContain('href="/matches/');
      // The API finds nothing for a wrong filter, which does not mean there is nothing.
      const wrong = await open(org, `/fixtures?${query}x`);
      expect(wrong.body, list).toContain('load this page fully');
      expect(wrong.body, list).not.toContain('There are no');
    }
    // Nothing asked for that could not be checked.
    expect((await open(org, '/fixtures')).body).not.toContain('load this page fully');
  });

  test('the widgets page of the workspace says so, and does not crash', async ({ page }) => {
    const { owner, org } = await leagueWithOwner('pub', 'nowidgets');
    await publish(owner, org);
    await login(page, owner.email);
    // A session cookie does not go by port.
    const address = `http://localhost:${PORT}/en/orgs/${org.id}/site/widgets`;
    const site = `/v1/public/sites/${org.slug}`;
    /** Past PUBLIC_CACHE_SECONDS, so that nothing is remembered. */
    const forgotten = () => page.waitForTimeout(1_100);
    for (const failing of [site, `${site}/competitions`, `${site}/teams`]) {
      await forgotten();
      trouble = (path) => (path === failing ? 500 : null);
      await page.goto(address);
      await expect(page.getByRole('heading', { level: 2 }), failing).toHaveText('Widgets');
      await expect(page.getByText('load this page fully'), failing).toBeVisible();
      expect(log).toContain(`${org.slug}: no widgets page`);
      // Unpublished between two answers.
      await forgotten();
      trouble = (path) => (path === failing ? 404 : null);
      await page.goto(address);
      await expect(page.getByText('Widgets only work once'), failing).toBeVisible();
    }
    trouble = () => null;
    await page.goto(address);
    await expect(page.getByRole('combobox', { name: 'Widget' })).toBeVisible();
  });

  test('the other pages show without the part that fails, and files fail as a whole', async () => {
    const { owner, org } = await leagueWithOwner('pub', 'pagedown');
    const { teams } = await league(owner, org, ['One', 'Two'], 'Cup');
    await publish(owner, org);
    const team = `/teams/${teams[0]!.id}`;
    trouble = (path) => (path.endsWith(`/sites/${org.slug}`) || path.endsWith(team) ? null : 500);
    for (const path of ['/fixtures', '/results', '/tables', '/teams', '/news', team]) {
      const res = await open(org, path);
      expect(res.status, path).toBe(200);
      expect(res.body, path).toContain('load this page fully');
      expect(res.body, path).not.toMatch(/There are no|There is no news|will appear here/);
    }
    for (const path of ['/calendar.ics', '/sitemap.xml']) {
      const res = await open(org, path);
      expect([path, res.status, res.body]).toEqual([path, 503, '']);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });
});
