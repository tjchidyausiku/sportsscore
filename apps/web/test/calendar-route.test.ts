import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../app/site/[slug]/calendar.ics/route';
import { clearSharedCaches } from '../lib/shared-cache';

const fetchMock = vi.fn<typeof fetch>();
const urls = () => fetchMock.mock.calls.map(([url]) => String(url));
const feed = (text: string) => () =>
  Promise.resolve(
    new Response(text, {
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'cache-control': 'public, max-age=30',
        'x-other': 'x',
      },
    }),
  );
const get = (query = '', slug = 'harare'): Promise<Response> =>
  GET(new Request(`http://web.test/calendar.ics${query}`), { params: Promise.resolve({ slug }) });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('PUBLIC_CACHE_SECONDS', '30');
  clearSharedCaches();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('GET /calendar.ics', () => {
  it('asks once for simultaneous and later requests, and says how old the answer is', async () => {
    fetchMock.mockImplementation(feed('one'));
    const both = await Promise.all([get('?teamId=t1&utm=a'), get('?utm=b&teamId=t1')]);
    expect(await Promise.all(both.map((res) => res.text()))).toEqual(['one', 'one']);
    vi.advanceTimersByTime(29_000);
    const later = await get('?teamId=t1');
    expect(await later.text()).toBe('one');
    expect(Object.fromEntries(later.headers)).toEqual({
      'content-type': 'text/calendar; charset=utf-8',
      'cache-control': 'public, max-age=30',
      age: '29',
    });
    expect(urls()).toEqual(['http://api.test/v1/public/sites/harare/calendar.ics?teamId=t1']);
  });

  it('is gone within the cache time after unpublishing', async () => {
    fetchMock.mockImplementationOnce(feed('one'));
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}', { status: 404 })));
    expect((await get()).status).toBe(200);
    vi.advanceTimersByTime(30_000);
    const res = await get();
    expect([res.status, res.headers.get('cache-control')]).toEqual([404, 'no-store']);
  });

  it('keeps sites and filters apart, and no failure', async () => {
    fetchMock.mockImplementation((url) => feed(String(url))());
    const bodies = await Promise.all(
      [get(), get('?teamId=a'), get('?divisionId=a'), get('', 'bulawayo')].map(async (res) =>
        (await res).text(),
      ),
    );
    expect(new Set(bodies).size).toBe(4);
    fetchMock.mockRejectedValueOnce(new Error('refused'));
    expect((await get('?teamId=b')).status).toBe(503);
    expect((await get('?teamId=b')).status).toBe(200);
  });

  it('keeps at most 50 feeds, dropping the oldest', async () => {
    fetchMock.mockImplementation(feed('x'));
    for (let i = 0; i <= 50; i++) await get(`?teamId=t${i}`);
    fetchMock.mockClear();
    await get('?teamId=t1');
    expect(fetchMock).not.toHaveBeenCalled();
    await get('?teamId=t0');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
