import { expect, test } from '@playwright/test';
import { leagueWithOwner, rawRequest, registerViaApi, run, siteAddress, siteHost } from './helpers';
import { WEB_URL } from './servers.cjs';
import {
  expectNoSidewaysScroll,
  get,
  league,
  picture,
  PNG,
  publish,
  withoutScripts,
} from './site-helpers';

test('news keeps line breaks and shows HTML as text', async ({ browser }) => {
  const { owner, org } = await leagueWithOwner('pc', 'news');
  const { news } = owner.api;
  const body = 'First line\nSecond <b>line</b>\n\nSee https://example.com/x';
  const slugs: string[] = [];
  for (let i = 1; i <= 11; i++) {
    const post = await news.create(org.id, { title: `Story ${i} & <i>more</i>`, body });
    await news.update(org.id, post.id, { published: true });
    slugs.push(post.slug);
  }
  await news.create(org.id, { title: 'A draft', body: 'Secret' });
  await publish(owner, org);

  await withoutScripts(browser, async (page) => {
    await page.goto(siteAddress(org.slug, '/news'));
    const posts = page.getByRole('article');
    await expect(posts).toHaveCount(10);
    await expect(posts.nth(0)).toContainText('Story 11 & <i>more</i>');
    await picture(page, 'news');
    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(posts).toHaveCount(1);
    await posts.getByRole('link').click();
    await expect(page).toHaveURL(siteAddress(org.slug, `/news/${slugs[0]}`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Story 1 & <i>more</i>');
    const text = page.getByRole('article').locator('p');
    expect(await text.innerText()).toBe(body);
    await expect(page.getByRole('article').locator('b, i, a')).toHaveCount(0);
    await picture(page, 'news-post');
  });
  const bad = await get(org, '/news?cursor=nope');
  expect(bad.status).toBe(200);
  expect(bad.body).toContain('Story 11');
});

test('each page has its own title, description, canonical address and share image', async () => {
  const { owner, org } = await leagueWithOwner('pc', 'meta');
  const { teams, match } = await league(owner, org, ['One', 'Two'], 'Cup');
  const { id } = await match(0, 1, 3);
  const post = await owner.api.news.create(org.id, { title: 'A "story"', body: 'Its\ntext' });
  await owner.api.news.update(org.id, post.id, { published: true });
  await publish(owner, org);
  const paths = [
    '/',
    '/fixtures',
    '/results',
    '/tables',
    '/teams',
    '/news',
    `/teams/${teams[0]!.id}`,
    `/matches/${id}`,
    `/news/${post.slug}`,
  ];

  /** What a page's head holds before any script has run. */
  const read = async (path: string) => {
    const res = await rawRequest(siteHost(org.slug), path, {
      headers: {
        // Next keeps metadata out of the head for browsers, unless told otherwise.
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0 Safari/537.36',
        'x-forwarded-host': 'evil.example',
        'x-forwarded-proto': 'https',
      },
    });
    expect(res.status, path).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body).not.toContain('evil.example');
    const head = res.body.slice(0, res.body.indexOf('</head>'));
    const find = (pattern: RegExp) => pattern.exec(head)?.[1];
    return {
      title: find(/<title>([^<]*)<\/title>/),
      description: find(/<meta name="description" content="([^"]*)"/),
      canonical: find(/<link rel="canonical" href="([^"]*)"/),
      image: find(/<meta property="og:image" content="([^"]*)"/),
    };
  };
  const pages = [];
  for (const path of paths) {
    const page = await read(`${path}?utm=1`);
    expect(page.canonical).toBe(siteAddress(org.slug, path));
    expect(page.image, path).toBeUndefined();
    pages.push(page);
  }
  expect(new Set(pages.map((p) => p.title)).size).toBe(paths.length);
  expect(new Set(pages.map((p) => p.description)).size).toBe(paths.length);
  expect(pages.every((p) => p.description)).toBe(true);
  expect(pages[7]!.title).toBe(`One v Two | ${org.name}`);
  expect(pages[8]).toMatchObject({
    title: `A &quot;story&quot; | ${org.name}`,
    description: 'Its text',
  });

  const { logoUrl } = await owner.api.site.setLogo(org.id, PNG, 'image/png');
  await new Promise((done) => setTimeout(done, 1_100));
  for (const path of paths) {
    expect((await read(path)).image, path).toBe(siteAddress(org.slug, logoUrl!));
  }
});

test("the sitemap lists public pages on the site's own address", async () => {
  const { owner, org } = await leagueWithOwner('pc', 'map');
  const { teams, match, played } = await league(owner, org, ['One', 'Two'], 'Cup');
  const next = await match(0, 1, 3);
  await played(1, 0, -3, [1, 0]);
  const post = await owner.api.news.create(org.id, { title: 'Out', body: 'x' });
  const files = ['/sitemap.xml', '/robots.txt', '/calendar.ics'];
  for (const path of files) expect((await get(org, path)).status, path).toBe(404);

  await owner.api.news.update(org.id, post.id, { published: true });
  await owner.api.news.create(org.id, { title: 'Hidden draft', body: 'x' });
  await publish(owner, org);
  await expect.poll(async () => (await get(org, '/')).status).toBe(200);
  const sitemap = await get(org, '/sitemap.xml');
  expect(sitemap.status).toBe(200);
  expect(sitemap.headers['content-type']).toBe('application/xml; charset=utf-8');
  const listed = [...sitemap.body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  const pages = ['/', '/fixtures', '/results', '/tables', '/teams', '/news', `/news/${post.slug}`];
  for (const path of [...pages, `/teams/${teams[0]!.id}`, `/matches/${next.id}`]) {
    expect(listed).toContain(siteAddress(org.slug, path));
  }
  expect(listed).toHaveLength(pages.length + 4);
  // Everything it lists is there.
  for (const url of listed) {
    expect((await get(org, new URL(url!).pathname)).status, url).toBe(200);
  }
  const robots = await get(org, '/robots.txt');
  expect(robots.headers['content-type']).toBe('text/plain; charset=utf-8');
  expect(robots.body).toContain(`Sitemap: ${siteAddress(org.slug, '/sitemap.xml')}\n`);

  // Not on the main address, and gone again with the site.
  for (const path of files) {
    expect((await rawRequest(new URL(WEB_URL).host, path)).status, path).toBe(404);
  }
  await owner.api.site.update(org.id, { published: false });
  await new Promise((done) => setTimeout(done, 1_100));
  for (const path of files) expect((await get(org, path)).status, path).toBe(404);
});

test('a new site reads sensibly on every page', async () => {
  const { owner, org } = await leagueWithOwner('pc', 'empty');
  await publish(owner, org);
  for (const [path, text] of [
    ['/fixtures', 'No matches are planned at the moment.'],
    ['/fixtures?view=all', 'There are no matches yet.'],
    ['/results', 'There are no results yet.'],
    ['/tables', 'Tables will appear here'],
    ['/teams', 'Teams will appear here'],
    ['/news', 'There is no news yet.'],
  ] as const) {
    const res = await get(org, path);
    expect([path, res.status]).toEqual([path, 200]);
    expect(res.body).toContain(text);
  }
  expect((await get(org, '/calendar.ics')).body).not.toContain('VEVENT');
  expect((await get(org, '/sitemap.xml')).body.match(/<loc>/g)).toHaveLength(6);
});

test('no page scrolls sideways at 360 px, whatever the names', async ({ page }) => {
  const owner = await registerViaApi('pc', 'long-owner');
  const org = await owner.api.orgs.create({
    type: 'LEAGUE',
    name: `Zimbabwe${'langalibalele'.repeat(8)}`,
    slug: `pc-long-${run}`,
    countryCode: 'ZW',
  });
  const names = [
    'Bulawayo Metropolitan Province Combined Old Boys Association Football Club',
    `Llanfair${'pwllgwyngyll'.repeat(5)}`,
  ];
  const { teams, match, played, tableReady } = await league(
    owner,
    org,
    names,
    'Contest'.repeat(12),
  );
  const venue = await owner.api.venues.create(org.id, {
    name: 'V'.repeat(100),
    address: 'A'.repeat(150),
  });
  await owner.api.teams.update(org.id, teams[1]!.id, { homeVenueId: venue.id });
  await played(0, 1, -2, [12345, 99999]);
  const fixture = await match(1, 0, 2);
  await owner.api.fixtures.update(org.id, fixture.id, { venueId: venue.id });
  const post = await owner.api.news.create(org.id, {
    title: 'N'.repeat(160),
    body: 'B'.repeat(900),
  });
  await owner.api.news.update(org.id, post.id, { published: true });
  await publish(owner, org);
  await tableReady();
  await page.setViewportSize({ width: 360, height: 800 });
  for (const [name, path] of [
    ['home', '/'],
    ['fixtures', '/fixtures'],
    ['results', '/results'],
    ['tables', '/tables'],
    ['teams', '/teams'],
    ['team', `/teams/${teams[1]!.id}`],
    ['match', `/matches/${fixture.id}`],
    ['news', '/news'],
    ['post', `/news/${post.slug}`],
  ] as const) {
    expect((await page.goto(siteAddress(org.slug, path)))?.status(), path).toBe(200);
    await expect(page.getByRole('banner')).toContainText(org.name);
    await expectNoSidewaysScroll(page);
    if (['tables', 'match'].includes(name)) await picture(page, `long-${name}`);
    await page.setViewportSize({ width: 360, height: 800 });
  }
});
