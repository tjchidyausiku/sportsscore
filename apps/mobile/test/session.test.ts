import { ApiError } from '@ss/sdk';
import { boot, type Booted } from '@/boot';
import { disk, network, secure } from './fakes';
import { accessToken, fixture, ME, ORG, pack, pair, secrets, serve } from './server';

const MATCH = fixture('f1', 'Dynamos', 'CAPS', '2026-12-23T13:00:00.000Z');
const MINUTE = 60_000;

async function signedIn(): Promise<Booted> {
  serve({ fixtures: [MATCH] });
  const app = await boot();
  await app.session.signIn('rudo@example.com', 'correct horse');
  return app;
}

/** Logs actions for the match without sending them. */
async function score(app: Booted, times: number): Promise<void> {
  const at = Date.now();
  await app.store.savePack(ME.id, ORG.id, pack(MATCH), { sentAt: at, receivedAt: at });
  for (let i = 0; i < times; i++) await app.store.add(ME.id, MATCH.id, { kind: 'finish' });
}

const user = (app: Booted) => app.session.state().user;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-23T12:00:00.000Z') });
});
afterEach(() => jest.useRealTimers());

describe('signing in', () => {
  it('keeps the tokens in SecureStore only, and logs nothing', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => {}),
    );
    const app = await signedIn();
    const [login] = network.sent('GET /me');
    expect(user(app)?.displayName).toBe('Rudo Moyo');
    expect(app.session.state().orgs).toEqual([ORG]);
    expect(secrets()).toContain('refresh-1');
    expect(secrets()).toContain(login?.token);
    expect(disk.dump()).toContain('Rudo Moyo');
    expect(disk.dump()).not.toContain('refresh-1');
    expect(disk.dump()).not.toContain(login?.token);
    for (const log of logs) {
      expect(log).not.toHaveBeenCalled();
      log.mockRestore();
    }
  });

  it('refuses a wrong password with the message of the server, and saves nothing', async () => {
    serve();
    network.on('POST /auth/login', { status: 401, body: { message: 'auth.invalidCredentials' } });
    const app = await boot();
    await expect(app.session.signIn('a@b.c', 'x')).rejects.toMatchObject({
      message: 'auth.invalidCredentials',
    });
    expect(user(app)).toBeNull();
    expect(secrets()).toBe('');
  });

  it('is all or nothing: without the organisations nobody is signed in', async () => {
    serve();
    network.on('GET /orgs', { status: 503 });
    const app = await boot();
    await expect(app.session.signIn('a@b.c', 'x')).rejects.toMatchObject({ status: 503 });
    expect(user(app)).toBeNull();
    expect(secrets()).toBe('');
    expect(network.sent('POST /auth/logout')).toHaveLength(1);
  });

  it('takes the page of a Wi-Fi sign-in for no answer', async () => {
    serve();
    network.on('POST /auth/login', { status: 200, body: undefined });
    const app = await boot();
    await expect(app.session.signIn('a@b.c', 'x')).rejects.toMatchObject({
      message: 'errors.network',
    });
  });

  it('is remembered after a restart without a connection', async () => {
    await signedIn();
    network.down = true;
    const again = await boot();
    expect(user(again)).toEqual(ME);
    expect(again.session.state().orgs).toEqual([ORG]);
  });

  it('is not remembered from tokens alone, as a reinstalled app finds them on an iPhone', async () => {
    secure.items.set('session', JSON.stringify({ ...pair('old'), renewAt: null }));
    const app = await boot();
    expect(user(app)).toBeNull();
    expect(secrets()).toBe('');
  });
});

describe('refreshing', () => {
  it.each([
    ['a network failure', () => (network.down = true)],
    ['429', () => network.on('POST /auth/refresh', { status: 429 })],
    ['503', () => network.on('POST /auth/refresh', { status: 503 })],
    ['a Wi-Fi sign-in page', () => network.on('POST /auth/refresh', { status: 200 })],
  ])('keeps the user signed in after %s, and tries the same token again', async (_, fail) => {
    const app = await signedIn();
    jest.advanceTimersByTime(20 * MINUTE);
    fail();
    await expect(app.session.api.orgs.list()).rejects.toBeInstanceOf(ApiError);
    expect(user(app)).toEqual(ME);
    expect(secrets()).toContain('refresh-1');

    network.down = false;
    serve();
    await expect(app.session.api.orgs.list()).resolves.toEqual([ORG]);
    expect(network.sent('POST /auth/refresh').at(-1)?.body).toEqual({ refreshToken: 'refresh-1' });
    expect(secrets()).toContain('refresh-2');
  });

  it('signs out only when it is refused, keeps what was not sent, and says how many', async () => {
    const app = await signedIn();
    await score(app, 3);
    network.on('GET /orgs', { status: 401 });
    network.on('POST /auth/refresh', {
      status: 401,
      body: { message: 'auth.invalidRefreshToken' },
    });
    await expect(app.session.api.orgs.list()).rejects.toMatchObject({ status: 401 });
    expect(app.session.state()).toEqual({ user: null, orgs: [], expired: { unsent: 3 } });
    expect(secrets()).toBe('');
    expect(disk.dump()).not.toContain('Rudo Moyo');
    expect(await app.store.unsentCount(ME.id)).toBe(3);
    expect(await app.store.pack(MATCH.id)).not.toBeNull();
  });

  it('happens once for everybody who needs it at the same time', async () => {
    const app = await signedIn();
    await score(app, 1);
    jest.advanceTimersByTime(20 * MINUTE);
    await Promise.all([
      app.session.api.orgs.list(),
      app.session.api.auth.me(),
      app.scoring.sync(MATCH.id),
    ]);
    expect(network.sent('POST /auth/refresh')).toHaveLength(1);
  });

  it('saves the new tokens before they are used', async () => {
    const app = await signedIn();
    jest.advanceTimersByTime(20 * MINUTE);
    let savedWhenUsed = false;
    network.on('GET /orgs', (request) => {
      savedWhenUsed = secrets().includes(String(request.token));
      return { status: 200, body: [ORG] };
    });
    await app.session.api.orgs.list();
    expect(savedWhenUsed).toBe(true);
  });

  it('goes on with tokens that could not be saved, and saves them later', async () => {
    const app = await signedIn();
    jest.advanceTimersByTime(20 * MINUTE);
    secure.failWrites = true;
    await expect(app.session.api.orgs.list()).resolves.toEqual([ORG]);
    expect(secrets()).not.toContain('refresh-2');
    secure.failWrites = false;
    await app.session.api.orgs.list();
    expect(secrets()).toContain('refresh-2');
    expect(network.sent('POST /auth/refresh')).toHaveLength(1);
  });

  it('leaves no tokens behind when the user signs out meanwhile', async () => {
    const app = await signedIn();
    jest.advanceTimersByTime(20 * MINUTE);
    let answer = (): void => {};
    network.on(
      'POST /auth/refresh',
      () => new Promise((r) => (answer = () => r({ status: 200, body: pair('refresh-2') }))),
    );
    const request = app.session.api.orgs.list().catch(() => 'failed');
    await jest.advanceTimersByTimeAsync(0);
    await app.session.end();
    answer();
    await request;
    await jest.advanceTimersByTimeAsync(0);
    expect(secrets()).toBe('');
    expect(user(app)).toBeNull();
  });
});

it('does not come back to life when the user signs out while new tokens are saved', async () => {
  const app = await signedIn();
  jest.advanceTimersByTime(20 * MINUTE);
  let saved = (): void => {};
  secure.busy = new Promise((r) => (saved = r));
  const request = app.session.api.orgs.list().catch(() => 'failed');
  await jest.advanceTimersByTimeAsync(0);
  const signedOut = app.session.end();
  saved();
  await Promise.all([request, signedOut]);
  expect(secrets()).toBe('');
  expect(await app.session.accessToken()).toBeNull();
});

describe('keeping a match', () => {
  it('measures the clock of the server by the request alone, not by renewing the tokens', async () => {
    const app = await signedIn();
    jest.advanceTimersByTime(20 * MINUTE);
    network.on('POST /auth/refresh', async () => {
      await new Promise((r) => setTimeout(r, 5000));
      return { status: 200, body: pair('refresh-2') };
    });
    const kept = app.scoring.savePack(ORG.id, MATCH.id);
    await jest.advanceTimersByTimeAsync(5000);
    await kept;
    expect((await app.store.pack(MATCH.id))?.serverAheadMs).toBe(0);
  });
});

describe('signing out', () => {
  it('works at once without a connection, and tries to tell the server', async () => {
    const app = await signedIn();
    await score(app, 0);
    network.down = true;
    await app.session.end();
    expect(app.session.state()).toEqual({ user: null, orgs: [], expired: null });
    expect(secrets()).toBe('');
    expect(disk.dump()).not.toMatch(/Rudo Moyo|Harare League|Tino Banda/);
    expect(network.sent('POST /auth/logout').map((r) => r.body)).toEqual([
      { refreshToken: 'refresh-1' },
    ]);
  });
});

describe('requests', () => {
  it('give up after 15 seconds', async () => {
    const app = await signedIn();
    network.on('GET /orgs', () => new Promise(() => {}));
    const outcome = app.session.api.orgs.list().catch((err: Error) => err.message);
    await jest.advanceTimersByTimeAsync(14_900);
    const early = await Promise.race([outcome, Promise.resolve('waiting')]);
    expect(early).toBe('waiting');
    await jest.advanceTimersByTimeAsync(200);
    expect(await outcome).toBe('errors.network');
  });
});

describe('sending', () => {
  const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';
  const sentAt = () => network.sent(SYNC).map((r) => (r.body as { sentAt: number }).sentAt);

  it('is stamped after the tokens were refreshed', async () => {
    const app = await signedIn();
    await score(app, 1);
    jest.advanceTimersByTime(20 * MINUTE);
    const asked = Date.now();
    network.on('POST /auth/refresh', async () => {
      await new Promise((r) => setTimeout(r, 5000));
      return { status: 200, body: pair('refresh-2') };
    });
    const outcome = app.scoring.sync(MATCH.id);
    await jest.advanceTimersByTimeAsync(5000);
    expect(await outcome).toBe('synced');
    expect(sentAt()).toEqual([asked + 5000]);
  });

  it('is stamped again when the server wanted other tokens', async () => {
    const app = await signedIn();
    await score(app, 1);
    const normal = network.routes.get(SYNC);
    network.on(SYNC, (request) => {
      const { refreshToken } = JSON.parse(secrets()) as { refreshToken: string };
      return refreshToken === 'refresh-1' ? { status: 401 } : normal!(request);
    });
    network.on('POST /auth/refresh', async () => {
      await new Promise((r) => setTimeout(r, 5000));
      return { status: 200, body: pair('refresh-2') };
    });
    const start = Date.now();
    const outcome = app.scoring.sync(MATCH.id);
    await jest.advanceTimersByTimeAsync(5000);
    expect(await outcome).toBe('synced');
    expect(sentAt()).toEqual([start, start + 5000]);
  });

  it('stops after 20 seconds in all, and keeps everything', async () => {
    const app = await signedIn();
    await score(app, 2);
    jest.advanceTimersByTime(20 * MINUTE);
    network.on('POST /auth/refresh', async () => {
      await new Promise((r) => setTimeout(r, 12_000));
      return { status: 200, body: pair('refresh-2') };
    });
    network.on(SYNC, () => new Promise(() => {}));
    let outcome: unknown;
    void app.scoring.sync(MATCH.id).then((o) => (outcome = o));
    await jest.advanceTimersByTimeAsync(19_900);
    expect(outcome).toBeUndefined();
    await jest.advanceTimersByTimeAsync(200);
    expect(outcome).toBe('offline');
    expect(await app.store.unsentCount(ME.id)).toBe(2);
  });

  it('uses one id for this phone, also after a restart and another sign-in', async () => {
    const app = await signedIn();
    await score(app, 1);
    await app.scoring.sync(MATCH.id);
    await app.session.end();
    const again = await signedIn();
    await score(again, 1);
    await again.scoring.sync(MATCH.id);
    const ids = network.sent(SYNC).map((r) => (r.body as { deviceId: string }).deviceId);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it('sends every match, and says what is left and why', async () => {
    const app = await signedIn();
    await score(app, 2);
    network.on(SYNC, {
      status: 409,
      body: { message: 'scoring.takenOver', holderName: 'Farai' },
    });
    expect(await app.scoring.syncAll()).toEqual({ left: 2, blocked: { takenOverBy: 'Farai' } });
    serve({ fixtures: [MATCH] });
    expect(await app.scoring.syncAll()).toEqual({ left: 0, blocked: null });
  });
});

describe('starting', () => {
  it('forgets matches that nobody touched for 14 days', async () => {
    const app = await signedIn();
    await score(app, 0);
    jest.advanceTimersByTime(13 * 24 * 60 * MINUTE);
    expect((await (await boot()).store.packs(ME.id)).length).toBe(1);
    jest.advanceTimersByTime(2 * 24 * 60 * MINUTE);
    expect((await (await boot()).store.packs(ME.id)).length).toBe(0);
  });

  it('refuses a database of a newer version of the app', async () => {
    disk.raw('scoring.db').exec('PRAGMA user_version = 99');
    await expect(boot()).rejects.toThrow('newer version');
  });
});

it('gives tokens a new number each time, or these tests would prove little', () => {
  expect(accessToken()).not.toBe(accessToken());
});
