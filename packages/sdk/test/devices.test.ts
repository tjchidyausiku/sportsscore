import { describe, expect, it, vi } from 'vitest';
import { createDeviceClient, createPublicClient, type FetchLike } from '../src';

const reply = (status: number, body?: unknown) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

function devices(respond: FetchLike, deviceCredential?: () => string | null) {
  const fetch = vi.fn<FetchLike>(respond);
  const client = createDeviceClient({ baseUrl: 'http://api.test/', fetch, deviceCredential });
  return { fetch, client };
}

describe('createDeviceClient', () => {
  it('registers without a credential', async () => {
    const { client, fetch } = devices(
      async () => reply(201, { deviceId: 'd', secret: 's' }),
      () => 'old.one',
    );
    await expect(client.register({ platform: 'ios', locale: 'en' })).resolves.toEqual({
      deviceId: 'd',
      secret: 's',
    });
    expect(fetch.mock.calls[0]).toEqual([
      'http://api.test/v1/devices',
      {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: '{"platform":"ios","locale":"en"}',
        credentials: 'omit',
      },
    ]);
  });

  it('sends the credential on the phone’s own routes', async () => {
    const { client, fetch } = devices(
      async (_url, init) =>
        init.method === 'GET' || init.method === 'PUT' ? reply(200, []) : reply(204),
      () => 'd.s',
    );
    await expect(client.update({ pushToken: null })).resolves.toBeUndefined();
    await expect(client.follows()).resolves.toEqual([]);
    await client.setFollows([{ slug: 'a', kind: 'TEAM', targetId: 't' }]);
    await expect(client.remove()).resolves.toBeUndefined();
    expect(
      fetch.mock.calls.map(([url, init]) => [
        init.method,
        url.replace('http://api.test/v1', ''),
        init.headers['x-device'],
        init.body,
      ]),
    ).toEqual([
      ['PATCH', '/devices/me', 'd.s', '{"pushToken":null}'],
      ['GET', '/devices/me/follows', 'd.s', undefined],
      [
        'PUT',
        '/devices/me/follows',
        'd.s',
        '{"follows":[{"slug":"a","kind":"TEAM","targetId":"t"}]}',
      ],
      ['DELETE', '/devices/me', 'd.s', undefined],
    ]);
  });

  it('turns a refusal and an unreachable API into typed errors', async () => {
    const refused = devices(async () => reply(401, { message: 'devices.unauthorized' }));
    await expect(refused.client.follows()).rejects.toMatchObject({
      status: 401,
      message: 'devices.unauthorized',
    });
    const down = devices(() => Promise.reject(new Error('refused')));
    await expect(down.client.follows()).rejects.toMatchObject({
      status: 0,
      message: 'errors.network',
    });
  });
});

describe('createPublicClient with a phone', () => {
  const headersSent = async (deviceCredential: () => string | null | Promise<string | null>) => {
    const fetch = vi.fn<FetchLike>(async () => reply(200, {}));
    await createPublicClient({ baseUrl: 'http://api.test', fetch, deviceCredential })
      .site('a')
      .get();
    return fetch.mock.calls[0]?.[1].headers;
  };

  it('sends the credential it has at the time', async () => {
    await expect(headersSent(async () => 'd.s')).resolves.toEqual({
      accept: 'application/json',
      'x-device': 'd.s',
    });
  });

  it('asks without it when there is none, or it cannot be read', async () => {
    const plain = { accept: 'application/json' };
    await expect(headersSent(() => null)).resolves.toEqual(plain);
    await expect(headersSent(() => Promise.reject(new Error('locked')))).resolves.toEqual(plain);
  });
});
