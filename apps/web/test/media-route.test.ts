import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../app/media/[key]/route';

const KEY = '0b9f6c1e-1111-4222-8333-444455556666.webp';
const CACHE = 'public, max-age=31536000, immutable';
const fetchMock = vi.fn<typeof fetch>();

const get = (key: string): Promise<Response> =>
  GET(new Request(`http://web.test/media/x`), { params: Promise.resolve({ key }) });

beforeEach(() => {
  process.env.API_URL = 'http://api.test';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /media/[key]', () => {
  it('passes the image through with its safety and caching headers', async () => {
    fetchMock.mockResolvedValue(
      new Response('bytes', {
        headers: {
          'content-type': 'image/webp',
          'cache-control': CACHE,
          'x-content-type-options': 'nosniff',
          'set-cookie': 'a=b',
        },
      }),
    );
    const res = await get(KEY);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://api.test/v1/public/media/${KEY}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('bytes');
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toBe(CACHE);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it.each(['../../v1/me', '..%2f.env', 'logo.png', `${KEY}?x=1`])(
    'answers 404 for %j without calling the API',
    async (key) => {
      const res = await get(key);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    [404, 404],
    [500, 502],
  ])('turns an API %i into an uncached %i', async (upstream, status) => {
    fetchMock.mockResolvedValue(new Response('no', { status: upstream }));
    const res = await get(KEY);
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers an uncached 502 when the API cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('refused'));
    const res = await get(KEY);
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
