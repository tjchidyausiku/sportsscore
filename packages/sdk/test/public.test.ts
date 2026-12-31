import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createPublicClient,
  verificationOf,
  type FetchInit,
  type FetchLike,
} from '../src';

const reply = (status: number, body: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => JSON.stringify(body),
});

function setup(respond: FetchLike, headers?: Record<string, string>) {
  const fetch = vi.fn<FetchLike>(respond);
  return { fetch, client: createPublicClient({ baseUrl: 'http://api.test/', fetch, headers }) };
}

describe('verificationOf', () => {
  it('says nothing for an answer without the field, and for a value that is not known', () => {
    expect(verificationOf({ verification: 'provisional' })).toBe('provisional');
    expect(verificationOf({ verification: 'confirmed' })).toBe('confirmed');
    for (const old of [{}, { verification: null }, { verification: 'league' }]) {
      expect(verificationOf(old)).toBeNull();
    }
  });
});

describe('createPublicClient', () => {
  it('reads a site and its competitions', async () => {
    const { client, fetch } = setup(async (url) => reply(200, { url }));
    const site = client.site('harare-league');
    await expect(site.get()).resolves.toEqual({
      url: 'http://api.test/v1/public/sites/harare-league',
    });
    await expect(site.competitions()).resolves.toEqual({
      url: 'http://api.test/v1/public/sites/harare-league/competitions',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reads fixtures, tables and teams', async () => {
    const { client, fetch } = setup(async () => reply(200, {}));
    const site = client.site('a');
    await site.fixtures();
    await site.fixtures({ view: 'results', divisionId: 'd/1', cursor: undefined, limit: 5 });
    await site.fixture('f/1');
    await site.standings('d/1');
    await site.teams();
    await site.team('t/1');
    expect(fetch.mock.calls.map(([url]) => url.replace('http://api.test/v1/public', ''))).toEqual([
      '/sites/a/fixtures',
      '/sites/a/fixtures?view=results&divisionId=d%2F1&limit=5',
      '/sites/a/fixtures/f%2F1',
      '/sites/a/divisions/d%2F1/standings',
      '/sites/a/teams',
      '/sites/a/teams/t%2F1',
    ]);
  });

  it('reads news', async () => {
    const { client, fetch } = setup(async () => reply(200, {}));
    const site = client.site('a');
    await site.news();
    await site.news({ cursor: 'x/y', limit: 3 });
    await site.newsPost('p/1');
    expect(fetch.mock.calls.map(([url]) => url.replace('http://api.test/v1/public', ''))).toEqual([
      '/sites/a/news',
      '/sites/a/news?cursor=x%2Fy&limit=3',
      '/sites/a/news/p%2F1',
    ]);
  });

  it('reads the directory and leaders', async () => {
    const { client, fetch } = setup(async () => reply(200, {}));
    await client.directory();
    await client.directory({ q: 'dyn & co', cursor: undefined, limit: 5 });
    await client.site('a').leaders('d/1');
    expect(fetch.mock.calls.map(([url]) => url.replace('http://api.test/v1/public', ''))).toEqual([
      '/directory',
      '/directory?q=dyn%20%26%20co&limit=5',
      '/sites/a/divisions/d%2F1/leaders',
    ]);
  });

  it('only ever sends a GET without credentials', async () => {
    const { client, fetch } = setup(async () => reply(200, []));
    await client.site('a').get();
    await client.site('a').competitions();
    const expected: FetchInit = {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'omit',
    };
    expect(fetch.mock.calls.map(([, init]) => init)).toEqual([expected, expected]);
  });

  it('adds the headers it was given', async () => {
    const { client, fetch } = setup(async () => reply(200, {}), { 'x-internal-token': 't' });
    await client.site('a').get();
    expect(fetch.mock.calls[0]?.[1].headers).toEqual({
      accept: 'application/json',
      'x-internal-token': 't',
    });
  });

  it('url-encodes the slug', async () => {
    const { client, fetch } = setup(async () => reply(200, {}));
    await client.site('../../me?x=1#y').get();
    expect(fetch.mock.calls[0]?.[0]).toBe(
      'http://api.test/v1/public/sites/..%2F..%2Fme%3Fx%3D1%23y',
    );
  });

  it.each([
    [404, { message: 'sites.notFound' }, 'sites.notFound'],
    [429, { message: 'rate.limited' }, 'rate.limited'],
    [500, { message: 'Internal server error' }, 'errors.unknown'],
  ])('turns a %i into a typed error', async (status, body, message) => {
    const { client } = setup(async () => reply(status, body));
    const err = await client
      .site('a')
      .get()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status, message });
  });

  it('reports an unreachable API and a dropped answer as errors.network', async () => {
    const dropped = { status: 200, ok: true, text: () => Promise.reject(new Error('reset')) };
    for (const respond of [() => Promise.reject(new Error('refused')), async () => dropped]) {
      const { client } = setup(respond);
      await expect(client.site('a').get()).rejects.toMatchObject({
        status: 0,
        message: 'errors.network',
      });
    }
  });
});
