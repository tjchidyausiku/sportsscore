import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findSite, siteApi } from '../lib/public-api';
import { clearSharedCaches } from '../lib/shared-cache';

const TOKEN = 'internal-token-for-this-test-000000';
const fetchMock = vi.fn<typeof fetch>();

const ok = (body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body)));
const fail = (status: number, message: string) => () =>
  Promise.resolve(new Response(JSON.stringify({ message }), { status }));
const urls = () => fetchMock.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('PUBLIC_CACHE_SECONDS', '30');
  vi.stubEnv('INTERNAL_API_TOKEN', TOKEN);
  clearSharedCaches();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('siteApi', () => {
  it('asks the public API with the internal token and a timeout, outside the Next cache', async () => {
    fetchMock.mockImplementation(ok({ name: 'Harare' }));
    expect(await siteApi('harare').get()).toEqual({ name: 'Harare' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://api.test/v1/public/sites/harare');
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'omit' });
    expect(new Headers(init?.headers).get('x-internal-token')).toBe(TOKEN);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('repeats an answer until it expires, and never after', async () => {
    fetchMock
      .mockImplementationOnce(ok({ name: 'Old' }))
      .mockImplementationOnce(ok({ name: 'New' }));
    expect(await siteApi('harare').get()).toEqual({ name: 'Old' });
    vi.advanceTimersByTime(29_999);
    expect(await siteApi('harare').get()).toEqual({ name: 'Old' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(await siteApi('harare').get()).toEqual({ name: 'New' });
  });

  it('counts the time from the request, not from a slow answer', async () => {
    fetchMock.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(4_000);
      return new Response(JSON.stringify({ name: 'Slow' }));
    });
    fetchMock.mockImplementationOnce(ok({ name: 'New' }));
    await siteApi('harare').get();
    vi.advanceTimersByTime(26_000);
    expect(await siteApi('harare').get()).toEqual({ name: 'New' });
  });

  it('raises the 404 of a site unpublished since its last answer', async () => {
    fetchMock.mockImplementationOnce(ok({ name: 'Old' }));
    fetchMock.mockImplementation(fail(404, 'sites.notFound'));
    await siteApi('harare').get();
    vi.advanceTimersByTime(30_000);
    await expect(siteApi('harare').get()).rejects.toMatchObject({ status: 404 });
    expect(await findSite('harare')).toBeNull();
  });

  it('does not remember errors', async () => {
    fetchMock.mockImplementationOnce(fail(404, 'sites.notFound'));
    fetchMock.mockImplementationOnce(fail(500, 'x'));
    fetchMock.mockRejectedValueOnce(new Error('refused'));
    fetchMock.mockImplementationOnce(ok({ name: 'Back' }));
    for (const status of [404, 500, 0]) {
      await expect(siteApi('harare').get()).rejects.toMatchObject({ status });
    }
    expect(await siteApi('harare').get()).toEqual({ name: 'Back' });
  });

  it('keeps sites and queries apart', async () => {
    fetchMock.mockImplementation((url) => ok({ url: String(url) })());
    const seen = [
      await siteApi('harare').get(),
      await siteApi('bulawayo').get(),
      await siteApi('harare').fixtures({ view: 'upcoming' }),
      await siteApi('harare').fixtures({ view: 'results' }),
      await siteApi('bulawayo').fixtures({ view: 'results' }),
      await siteApi('../harare').get(),
    ];
    expect(new Set(seen.map((s) => JSON.stringify(s))).size).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('hands out separate copies', async () => {
    fetchMock.mockImplementation(ok({ name: 'Harare' }));
    (await siteApi('harare').get()).name = 'Changed';
    expect(await siteApi('harare').get()).toEqual({ name: 'Harare' });
  });

  it('sends one request for simultaneous askers, also when it fails', async () => {
    fetchMock.mockImplementationOnce(ok({ name: 'Harare' }));
    await Promise.all([1, 2, 3].map(() => siteApi('harare').get()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockImplementationOnce(fail(500, 'x'));
    const both = await Promise.allSettled([1, 2].map(() => siteApi('other').get()));
    expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('remembers at most 500 answers, dropping the oldest', async () => {
    fetchMock.mockImplementation(ok({}));
    for (let i = 0; i <= 500; i++) await siteApi(`club-${i}`).get();
    fetchMock.mockClear();
    await siteApi('club-1').get();
    await siteApi('club-500').get();
    expect(fetchMock).not.toHaveBeenCalled();
    await siteApi('club-0').get();
    expect(urls()).toEqual(['http://api.test/v1/public/sites/club-0']);
  });

  it('keeps answers to requests with a cursor apart, so that they push no others out', async () => {
    fetchMock.mockImplementation(ok({ items: [], nextCursor: null }));
    await siteApi('harare').get();
    for (let i = 0; i <= 500; i++) await siteApi('harare').fixtures({ cursor: `c${i}` });
    fetchMock.mockClear();
    await siteApi('harare').get();
    // Middleware and the page of a widget still share one.
    await siteApi('harare').fixtures({ cursor: 'c500' });
    expect(fetchMock).not.toHaveBeenCalled();
    await siteApi('harare').fixtures({ cursor: 'c0' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('remembers nothing when PUBLIC_CACHE_SECONDS is 0', async () => {
    vi.stubEnv('PUBLIC_CACHE_SECONDS', '0');
    fetchMock.mockImplementation(ok({}));
    await siteApi('harare').get();
    await siteApi('harare').get();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('findSite', () => {
  it('passes on every failure but a 404', async () => {
    fetchMock.mockImplementation(fail(503, 'x'));
    await expect(findSite('harare')).rejects.toMatchObject({ status: 503 });
  });
});
