import { ApiError } from '@ss/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mapHref } from '../lib/map-link';
import { siteApi } from '../lib/public-api';
import { clearSharedCaches } from '../lib/shared-cache';
import { siteDates } from '../lib/site-dates';
import { pageMetadata, summary } from '../lib/site-metadata';
import { one, pageAt, withQuery } from '../lib/site-query';
import { sitemapPaths, sitemapXml } from '../lib/sitemap';
import { positionName, sideFieldName } from '../lib/sport-text';
import { createTranslator } from '@ss/i18n';
import { SITE } from './site-fixtures';

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('WEB_ORIGIN', 'https://app.example.com');
  vi.stubEnv('SITE_DOMAIN', 'example.com');
  clearSharedCaches();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('siteDates', () => {
  it("writes English day first, in the site's timezone", () => {
    const dates = siteDates('en', 'Africa/Harare');
    expect(dates.day('2026-12-23T13:00:00Z')).toBe('Wed 23 Dec 2026');
    // Past midnight in Harare already.
    expect(dates.day('2026-12-23T22:30:00Z')).toBe('Thu 24 Dec 2026');
    expect(dates.time('2026-12-23T22:30:00Z')).toBe('00:30');
  });

  it('writes other languages as their own locale does', () => {
    const own = new Intl.DateTimeFormat('nd', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Africa/Harare',
    }).format(new Date('2026-12-23T13:00:00Z'));
    expect(siteDates('nd', 'Africa/Harare').day('2026-12-23T13:00:00Z')).toBe(own);
  });

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('keeps a calendar date in %s', (zone) => {
    expect(siteDates('en', zone).calendarDay('2026-11-30')).toBe('Mon 30 Nov 2026');
  });
});

describe('query helpers', () => {
  it('takes one value of a parameter', () => {
    expect([one('a'), one(['a', 'b']), one(''), one([]), one(undefined)]).toEqual([
      'a',
      'a',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('builds encoded links without the parameters that are not set', () => {
    expect(withQuery('/fixtures', { divisionId: undefined })).toBe('/fixtures');
    expect(withQuery('/fixtures', { divisionId: 'a&b', cursor: 'x' })).toBe(
      '/fixtures?divisionId=a%26b&cursor=x',
    );
  });

  it('gives the first page for a cursor that the API refuses, and only for that', async () => {
    const page = { items: [1], nextCursor: null };
    const load = (status: number) => (cursor?: string) =>
      cursor ? Promise.reject(new ApiError(status, 'x')) : Promise.resolve(page);
    expect(await pageAt(load(400), 'bad')).toEqual({ ...page, first: true });
    await expect(pageAt(load(500), 'good')).rejects.toMatchObject({ status: 500 });
    expect(await pageAt(() => Promise.resolve(page), 'good')).toEqual({ ...page, first: false });
  });
});

describe('mapHref', () => {
  const venue = { name: 'Rufaro & Co', address: 'Mbare, Harare', latitude: null, longitude: null };

  it('goes by coordinates, also at zero, else by name and address', () => {
    const query = (v: Parameters<typeof mapHref>[0]) =>
      new URL(mapHref(v)).searchParams.get('query');
    expect(query({ ...venue, latitude: 0, longitude: 31.05 })).toBe('0,31.05');
    expect(query(venue)).toBe('Rufaro & Co, Mbare, Harare');
    expect(query({ ...venue, address: null })).toBe('Rufaro & Co');
    expect(mapHref(venue)).toMatch(/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/);
  });
});

describe('sport words', () => {
  it('uses the words of the sport, and copes with ones it has dropped', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = createTranslator('en');
    expect(positionName('football', 'GK', t)).toBe('Goalkeeper');
    expect(positionName('football', 'LIBERO', t)).toBe('LIBERO');
    expect(sideFieldName('rugby', 'tries', t)).toBe('Tries');
    expect(sideFieldName('rugby', 'gone', t)).toBeNull();
  });
});

describe('pageMetadata', () => {
  it("has the site's own absolute addresses, and a share image only with a logo", () => {
    const page = { title: 'News', description: 'a\n\n b', path: '/news' };
    const meta = pageMetadata({ ...SITE, logoUrl: '/media/x.webp' }, page);
    expect(meta).toMatchObject({
      title: { absolute: 'News | Harare League' },
      description: 'a b',
      alternates: { canonical: 'https://harare.example.com/news' },
      openGraph: { images: ['https://harare.example.com/media/x.webp'] },
    });
    expect(pageMetadata(SITE, page).openGraph?.images).toBeUndefined();
  });

  it('shortens a long text without cutting a character apart', () => {
    expect(summary('⚽'.repeat(160))).toBe('⚽'.repeat(160));
    expect(summary('😀'.repeat(161))).toBe(`${'😀'.repeat(159)}…`);
  });
});

describe('sitemap', () => {
  const division = (id: string) => ({ id, name: id });
  const season = (id: string, current: boolean, divisions: string[]) => ({
    id,
    name: id,
    startsOn: '2026-01-01',
    endsOn: '2026-12-31',
    current,
    divisions: divisions.map(division),
  });

  /** An API whose lists of matches and news never end. */
  function endless(divisions: string[]) {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (input: string) => {
      const { pathname, searchParams } = new URL(input);
      const name = pathname.split('/').at(-1)!;
      asked.push(`${name} ${searchParams.get('divisionId') ?? ''}`.trim());
      const n = asked.length;
      const body = {
        competitions: [
          {
            id: 'c',
            name: 'c',
            sport: 'football',
            seasons: [season('now', true, divisions), season('old', false, ['old'])],
          },
        ],
        teams: [{ id: 't1' }],
        news: { items: [{ slug: `post-${n}` }], nextCursor: `c${n}` },
        fixtures: { items: [{ id: `f${n}` }], nextCursor: `c${n}` },
      }[name];
      return Promise.resolve(new Response(JSON.stringify(body)));
    });
    return asked;
  }

  it('lists pages, teams, matches of current seasons and news, with a bounded number of requests', async () => {
    const asked = endless(['d1', 'd2']);
    const { value: paths } = await sitemapPaths('harare');
    expect(paths.slice(0, 7)).toEqual([
      '/',
      '/fixtures',
      '/results',
      '/tables',
      '/teams',
      '/news',
      '/teams/t1',
    ]);
    expect(asked.filter((a) => a === 'news')).toHaveLength(10);
    expect(asked.filter((a) => a.startsWith('fixtures'))).toHaveLength(60);
    expect(asked).not.toContain('fixtures old');
    expect(paths.filter((p) => p.startsWith('/matches/'))).toHaveLength(60);
    expect(paths.filter((p) => p.startsWith('/news/'))).toHaveLength(10);
  });

  it('keeps the finished list for the cache time, and none of its parts', async () => {
    const asked = endless(['d1']);
    const [one, two] = await Promise.all([sitemapPaths('harare'), sitemapPaths('harare')]);
    const requests = asked.length;
    expect(two.value).toEqual(one.value);
    expect(requests).toBe(1 + 1 + 10 + 60);
    vi.setSystemTime(Date.now() + 29_000);
    expect(await sitemapPaths('harare')).toEqual({ value: one.value, age: 29 });
    expect(asked).toHaveLength(requests);
    // Not taken from the sitemap's requests.
    await siteApi('harare').teams();
    expect(asked).toHaveLength(requests + 1);
    vi.setSystemTime(Date.now() + 1_000);
    await sitemapPaths('harare');
    expect(asked).toHaveLength(2 * requests + 1);
  });

  it('is not kept when a part fails', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}', { status: 500 })));
    await expect(sitemapPaths('harare')).rejects.toMatchObject({ status: 500 });
    endless(['d1']);
    expect((await sitemapPaths('harare')).age).toBe(0);
  });

  it('escapes XML', () => {
    const xml = sitemapXml([`https://x.example/?a=1&b='"<>`]);
    expect(xml).toContain('<loc>https://x.example/?a=1&amp;b=&apos;&quot;&lt;&gt;</loc>');
  });
});
