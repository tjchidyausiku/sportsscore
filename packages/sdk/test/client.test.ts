import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, type FetchLike, type FetchResponseLike } from '../src';

function res(status: number, body?: unknown): FetchResponseLike {
  const text = body === undefined ? '' : JSON.stringify(body);
  return { status, ok: status >= 200 && status < 300, text: async () => text };
}

const ME = { id: 'u1', email: 'a@b.co', displayName: 'Taka', locale: 'en', memberships: [] };

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function mockFetch(handler: (call: Call) => FetchResponseLike | Promise<FetchResponseLike>) {
  const calls: Call[] = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    const call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    return handler(call);
  });
  return { fetch, calls };
}

describe('createApiClient', () => {
  it('sends the bearer token and parses JSON', async () => {
    const { fetch, calls } = mockFetch(() => res(200, ME));
    const api = createApiClient({ baseUrl: 'http://api.test/', getAccessToken: () => 'A1', fetch });
    await expect(api.auth.me()).resolves.toEqual(ME);
    expect(calls[0]?.url).toBe('http://api.test/v1/me');
    expect(calls[0]?.headers.authorization).toBe('Bearer A1');
  });

  it('posts JSON bodies to the right endpoints', async () => {
    const { fetch, calls } = mockFetch(() => res(201, { id: 'o1' }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await api.orgs.create({
      type: 'LEAGUE',
      name: 'Harare Premier',
      slug: 'hp',
      countryCode: 'ZW',
    });
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('http://api.test/v1/orgs');
    expect(calls[0]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      type: 'LEAGUE',
      name: 'Harare Premier',
      slug: 'hp',
      countryCode: 'ZW',
    });
  });

  it('url-encodes path params', async () => {
    const { fetch, calls } = mockFetch(() => res(200, { organisationId: 'o', role: 'FAN' }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await api.orgs.acceptInvite('a/b?c');
    expect(calls[0]?.url).toBe('http://api.test/v1/invitations/a%2Fb%3Fc/accept');
  });

  it('returns undefined for 204 responses', async () => {
    const { fetch } = mockFetch(() => res(204));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => null, fetch });
    await expect(api.auth.logout('R1')).resolves.toBeUndefined();
  });

  it('maps error responses to a typed ApiError', async () => {
    const { fetch } = mockFetch(() => res(409, { message: 'orgs.slugTaken', statusCode: 409 }));
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    const err = await api.orgs.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, message: 'orgs.slugTaken' });
  });

  it('maps validation arrays and unparseable bodies to generic keys', async () => {
    const { fetch } = mockFetch((c) =>
      c.url.endsWith('/orgs')
        ? res(400, { message: ['slug must be a string'], error: 'Bad Request' })
        : { status: 502, ok: false, text: async () => '<html>' },
    );
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await expect(api.orgs.list()).rejects.toMatchObject({
      status: 400,
      message: 'errors.validation',
    });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 502, message: 'errors.unknown' });
  });

  it('maps network failures to status 0', async () => {
    const fetch = vi.fn<FetchLike>(async () => {
      throw new TypeError('fetch failed');
    });
    const api = createApiClient({ baseUrl: 'http://api.test', getAccessToken: () => 'A1', fetch });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 0, message: 'errors.network' });
  });

  it('on 401 refreshes once and retries once with the new token', async () => {
    const { fetch, calls } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, ME)
        : res(401, { message: 'auth.unauthorized' }),
    );
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://api.test',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.me()).resolves.toEqual(ME);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.headers.authorization)).toEqual(['Bearer OLD', 'Bearer NEW']);
  });

  it('does not loop when the retried request is still 401', async () => {
    const { fetch } = mockFetch(() => res(401, { message: 'auth.unauthorized' }));
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://api.test',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.me()).rejects.toMatchObject({
      status: 401,
      message: 'auth.unauthorized',
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry when refresh fails (returns null or throws)', async () => {
    const { fetch } = mockFetch(() => res(401, { message: 'auth.unauthorized' }));
    const failNull = vi.fn(async () => null);
    const api1 = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh: failNull,
      fetch,
    });
    await expect(api1.auth.me()).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);

    const failThrow = vi.fn(async () => {
      throw new Error('boom');
    });
    const api2 = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh: failThrow,
      fetch,
    });
    await expect(api2.auth.me()).rejects.toMatchObject({
      status: 401,
      message: 'auth.unauthorized',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(failThrow).toHaveBeenCalledTimes(1);
  });

  it('single-flights refresh: two parallel 401s trigger one refresh', async () => {
    const { fetch } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, [])
        : res(401, { message: 'auth.unauthorized' }),
    );
    let release!: (t: string) => void;
    const onRefresh = vi.fn(() => new Promise<string>((r) => (release = r)));
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    const both = Promise.all([api.orgs.list(), api.auth.me()]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    release('NEW');
    await expect(both).resolves.toEqual([[], []]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('a late 401 for an already-refreshed token reuses the refresh result', async () => {
    let current = 'OLD';
    const { fetch } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, [])
        : res(401, { message: 'auth.unauthorized' }),
    );
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => current,
      onRefresh,
      fetch,
    });
    await api.orgs.list();
    // A second call that still sends the stale token after the refresh finished.
    await api.orgs.list();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    current = 'NEW';
    await api.orgs.list();
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('never refreshes for credential endpoints (a 401 from login is a real error)', async () => {
    const { fetch } = mockFetch(() => res(401, { message: 'auth.invalidCredentials' }));
    const onRefresh = vi.fn(async () => 'NEW');
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({
      status: 401,
      message: 'auth.invalidCredentials',
    });
    await expect(api.auth.refresh('R1')).rejects.toMatchObject({ status: 401 });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0]?.[1].headers.authorization).toBeUndefined();
  });
  it('maps a failure while reading the response body to errors.network', async () => {
    const fetch = vi.fn<FetchLike>(async () => ({
      status: 200,
      ok: true,
      text: async () => {
        throw new TypeError('terminated');
      },
    }));
    const api = createApiClient({ baseUrl: 'http://x', getAccessToken: () => 'A1', fetch });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 0, message: 'errors.network' });
  });

  it('surfaces an ApiError thrown by onRefresh instead of the 401, and does not cache it', async () => {
    const { fetch } = mockFetch((c) =>
      c.headers.authorization === 'Bearer NEW'
        ? res(200, ME)
        : res(401, { message: 'auth.unauthorized' }),
    );
    const onRefresh = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ApiError(0, 'errors.network'))
      .mockResolvedValueOnce('NEW');
    const api = createApiClient({
      baseUrl: 'http://x',
      getAccessToken: () => 'OLD',
      onRefresh,
      fetch,
    });
    await expect(api.auth.me()).rejects.toMatchObject({ status: 0, message: 'errors.network' });
    // The failed refresh is not remembered: the next 401 refreshes again.
    await expect(api.auth.me()).resolves.toEqual(ME);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });
});
