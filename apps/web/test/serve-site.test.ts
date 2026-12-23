import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSharedCaches } from '../lib/shared-cache';
import { serveSite } from '../lib/site-routing';

let asked: string[];
let answer: (path: string) => number;

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
  clearSharedCaches();
  asked = [];
  answer = () => 200;
  vi.stubGlobal('fetch', (input: string) => {
    const path = input.replace('http://api.test/v1/public/sites/harare', '');
    asked.push(path);
    return Promise.resolve(new Response('{}', { status: answer(path) }));
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The status, the path that Next renders, and what the layout is told of the visitor's path. */
async function serve(path: string) {
  const req = new NextRequest(`http://harare.example.com${path}`, {
    headers: { 'x-site-path': '/forged' },
  });
  const res = await serveSite(req, 'harare');
  const to = res.headers.get('x-middleware-rewrite');
  return [
    res.status,
    to && new URL(to).pathname + new URL(to).search,
    res.headers.get('x-middleware-request-x-site-path'),
  ];
}

describe('serveSite', () => {
  it.each([
    '/fixtures',
    '/results',
    '/tables',
    '/teams',
    '/news',
    '/calendar.ics',
    '/sitemap.xml',
    '/robots.txt',
  ])('serves %s', async (path) => {
    expect(await serve(`${path}?a=1`)).toEqual([200, `/site/harare${path}?a=1`, path]);
    expect(asked).toEqual(['']);
  });

  it('serves the home page', async () => {
    expect(await serve('/')).toEqual([200, '/site/harare', '/']);
  });

  it.each([
    ['/teams/t1', '/teams/t1'],
    ['/matches/f1', '/fixtures/f1'],
    ['/news/a-post', '/news/a-post'],
  ])('serves %s when the API has it', async (path, api) => {
    expect(await serve(path)).toEqual([200, `/site/harare${path}`, path]);
    expect(asked).toEqual(['', api]);
    answer = (p) => (p === '' ? 200 : 404);
    clearSharedCaches();
    expect(await serve(path)).toEqual([404, '/site/harare/not-found', '']);
  });

  it.each([
    '/matches',
    '/fixtures/x',
    '/tables/x/y',
    '/teams/t1/x',
    '/news/a/b',
    '/calendar.ics/x',
    '/constructor/x',
    '/teams/..%2Fnews',
    '/teams/%74eam',
    `/news/${'a'.repeat(81)}`,
    '/Fixtures',
  ])('has nothing at %s, without asking for it', async (path) => {
    expect(await serve(path)).toEqual([404, '/site/harare/not-found', '']);
    expect(asked).toEqual(['']);
  });

  it('is unavailable, not missing, when the API fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = (p) => (p === '' ? 200 : 500);
    expect(await serve('/teams/t1')).toEqual([503, null, null]);
    expect(log).toHaveBeenCalledOnce();
  });
});
