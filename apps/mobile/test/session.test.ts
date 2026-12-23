import { ApiError, type Me } from '@ss/sdk';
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
async function score(app: Booted, times: number, match = MATCH): Promise<void> {
  const at = Date.now();
  await app.store.savePack(ME.id, ORG.id, pack(match), { sentAt: at, receivedAt: at });
  for (let i = 0; i < times; i++) await app.store.add(ME.id, match.id, { kind: 'finish' });
}

/** Somebody else who uses this phone. */
const FARAI: Me = { ...ME, id: 'u2', email: 'farai@example.com', displayName: 'Farai Dube' };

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
    expect(app.session.state()).toMatchObject({ user: null, orgs: [], expired: { unsent: 3 } });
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
    expect(app.session.state()).toMatchObject({ user: null, orgs: [], expired: null });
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

describe('sending everything', () => {
  const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';
  const many = Array.from({ length: 6 }, (_, i) =>
    fixture(`m${i}`, `Home ${i}`, `Away ${i}`, '2026-12-23T13:00:00.000Z'),
  );
  /** Of six saved matches, the first few have something to send. */
  async function scored(count: number): Promise<Booted> {
    const app = await signedIn();
    for (const [i, match] of many.entries()) await score(app, i < count ? 1 : 0, match);
    return app;
  }

  it('gives up after one try to renew the tokens on a dead connection', async () => {
    const app = await scored(4);
    jest.advanceTimersByTime(20 * MINUTE);
    network.on('POST /auth/refresh', () => new Promise(() => {}));
    let outcome: unknown;
    void app.scoring.syncAll().then((o) => (outcome = o));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(outcome).toEqual({ left: 4, blocked: 'offline' });
    expect(network.sent('POST /auth/refresh')).toHaveLength(1);
    expect(user(app)).toEqual(ME);
  });

  it('asks for no token when nothing waits', async () => {
    const app = await scored(0);
    jest.advanceTimersByTime(20 * MINUTE);
    network.requests.length = 0;
    expect(await app.scoring.syncAll()).toEqual({ left: 0, blocked: null });
    expect(network.requests).toEqual([]);
  });

  it('stops at the first match that gets no answer', async () => {
    const app = await scored(6);
    network.on(SYNC, { status: 503 });
    expect(await app.scoring.syncAll()).toEqual({ left: 6, blocked: 'offline' });
    expect(network.sent(SYNC).length).toBeLessThanOrEqual(3);
  });

  it('goes on past a match that is refused', async () => {
    const app = await scored(6);
    network.on(SYNC, { status: 403 });
    expect(await app.scoring.syncAll()).toEqual({ left: 6, blocked: 'forbidden' });
    expect(network.sent(SYNC)).toHaveLength(6);
  });

  it('can be stopped, and sends nothing more then', async () => {
    const app = await scored(6);
    network.on(SYNC, () => new Promise(() => {}));
    const cancel = new AbortController();
    let outcome: unknown;
    void app.scoring.syncAll(cancel.signal).then((o) => (outcome = o));
    await jest.advanceTimersByTimeAsync(100);
    expect(network.sent(SYNC)).toHaveLength(3);
    cancel.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(outcome).toMatchObject({ left: 6 });
    await jest.advanceTimersByTimeAsync(30_000);
    expect(network.sent(SYNC)).toHaveLength(3);
  });

  it('can be stopped while the tokens are renewed', async () => {
    const app = await scored(1);
    jest.advanceTimersByTime(20 * MINUTE);
    network.on('POST /auth/refresh', () => new Promise(() => {}));
    const cancel = new AbortController();
    let outcome: unknown;
    void app.scoring.syncAll(cancel.signal).then((o) => (outcome = o));
    await jest.advanceTimersByTimeAsync(100);
    cancel.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(outcome).toMatchObject({ left: 1 });
  });
});

describe('signing out during a sync', () => {
  const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';
  const PACK = 'GET /orgs/*/scoring/fixtures/*';

  it('ends it, and its answer does not bring the squads back', async () => {
    const app = await signedIn();
    await score(app, 1);
    // An admin typed the result, so the sync fetches the whole match when it has sent all.
    network.on(SYNC, (request) => {
      const { ops } = request.body as { ops: { opId: string }[] };
      return {
        status: 200,
        body: {
          results: ops.map(({ opId }) => ({ opId, outcome: 'applied' })),
          state: { ...pack(MATCH).state, resultSource: 'MANUAL' },
        },
      };
    });
    let answer = (): void => {};
    network.on(
      PACK,
      () => new Promise((r) => (answer = () => r({ status: 200, body: pack(MATCH) }))),
    );
    let outcome: unknown;
    void app.scoring.sync(MATCH.id).then((o) => (outcome = o));
    await jest.advanceTimersByTimeAsync(0);
    expect(network.sent(PACK)).toHaveLength(1);
    await app.session.end();
    expect(outcome).toBe('signedOut');
    answer();
    await jest.advanceTimersByTimeAsync(1000);
    expect(disk.dump()).not.toContain('Tino Banda');
  });

  it('sends nothing more for the user who left', async () => {
    const app = await signedIn();
    await score(app, 2);
    network.on(SYNC, () => new Promise(() => {}));
    void app.scoring.sync(MATCH.id);
    await jest.advanceTimersByTimeAsync(0);
    await app.session.end();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(network.sent(SYNC)).toHaveLength(1);
    expect(await app.store.unsentCount(ME.id)).toBe(2);
  });
});

describe('a second user of the phone', () => {
  const asFarai = (app: Booted) => {
    serve({ fixtures: [MATCH], me: FARAI });
    return app.session.signIn('farai@example.com', 'x');
  };

  it('takes the place of the first, whose unsent actions stay and are named', async () => {
    const app = await signedIn();
    await score(app, 2);
    await score(app, 0, fixture('other', 'A', 'B', MATCH.kickoffAt));
    await asFarai(app);
    expect(app.session.state()).toMatchObject({
      user: FARAI,
      expired: { unsent: 2, userId: ME.id },
    });
    expect(network.sent('POST /auth/logout')).toHaveLength(1);
    expect(await app.store.unsentCount(ME.id)).toBe(2);
    expect((await app.store.packs(ME.id)).map((p) => p.fixture.id)).toEqual([MATCH.id]);

    // Also after a restart and the second user's sign-out.
    const again = await boot();
    expect(user(again)).toEqual(FARAI);
    await again.session.end();
    expect(again.session.state().expired).toEqual({ unsent: 2, userId: ME.id });
    await signedIn();
    expect((await boot()).session.state().expired).toBeNull();
  });

  it('does not remove the notice about the first, whom the server signed out', async () => {
    const app = await signedIn();
    await score(app, 3);
    network.on('GET /orgs', { status: 401 });
    network.on('POST /auth/refresh', { status: 401 });
    await app.session.api.orgs.list().catch(() => {});
    await asFarai(app);
    await app.session.refreshProfile();
    expect(app.session.state().expired).toEqual({ unsent: 3, userId: ME.id });
  });

  it('keeps their own tokens when those of the first are renewed while they are saved', async () => {
    const app = await signedIn();
    let answer = (): void => {};
    network.on('GET /orgs', { status: 401 });
    network.on(
      'POST /auth/refresh',
      () => new Promise((r) => (answer = () => r({ status: 200, body: pair('refresh-old') }))),
    );
    void app.session.api.orgs.list().catch(() => {});
    await jest.advanceTimersByTimeAsync(0);
    serve({ fixtures: [MATCH] });
    network.on('POST /auth/login', () => ({ status: 200, body: pair('refresh-new') }));
    let saved = (): void => {};
    secure.busy = new Promise((r) => (saved = r));
    const signingIn = app.session.signIn('rudo@example.com', 'x');
    await jest.advanceTimersByTimeAsync(0);
    answer();
    await jest.advanceTimersByTimeAsync(0);
    saved();
    await signingIn;
    await jest.advanceTimersByTimeAsync(0);
    expect(secrets()).toContain('refresh-new');
    expect(secrets()).not.toContain('refresh-old');
  });

  it.each([
    [
      'the server signs the second one out',
      async (app: Booted) => {
        network.on('GET /orgs', { status: 401 });
        network.on('POST /auth/refresh', { status: 401 });
        await app.session.api.orgs.list().catch(() => {});
        return app;
      },
    ],
    [
      'the phone loses the tokens of the second one',
      async () => {
        secure.items.clear();
        return boot();
      },
    ],
  ])('keeps the notice about the first when %s with nothing unsent', async (_, lose) => {
    const app = await signedIn();
    await score(app, 2);
    await asFarai(app);
    const after = await lose(app);
    const notice = { unsent: 2, userId: ME.id };
    expect(after.session.state()).toMatchObject({ user: null, expired: notice });
    expect((await boot()).session.state().expired).toEqual(notice);
  });

  it('is not mixed up with the first when tokens are being renewed', async () => {
    const app = await signedIn();
    jest.advanceTimersByTime(20 * MINUTE);
    let answer = (): void => {};
    network.on(
      'POST /auth/refresh',
      () => new Promise((r) => (answer = () => r({ status: 200, body: pair('refresh-old') }))),
    );
    void app.session.accessToken();
    await jest.advanceTimersByTimeAsync(0);
    await asFarai(app);
    answer();
    await jest.advanceTimersByTimeAsync(0);
    expect(secrets()).toContain('refresh-1');
    expect(secrets()).not.toContain('refresh-old');
  });
});

describe('one at a time', () => {
  const settle = () => jest.advanceTimersByTimeAsync(0);
  /** Holds what is read from or written to SecureStore until it is called. */
  const hold = (what: 'busy' | 'busyReads') => {
    let release = (): void => {};
    secure[what] = new Promise((r) => (release = r));
    return release;
  };

  it('a late failure to read the tokens does not undo a sign-in', async () => {
    await signedIn();
    secure.failReads = true;
    const app = await boot();
    const release = hold('busyReads');
    const again = app.session.restore();
    const signingIn = app.session.signIn('rudo@example.com', 'x');
    await settle();
    release();
    await Promise.all([again, signingIn]);
    expect(app.session.state()).toMatchObject({ user: ME, unreadable: false });
    expect(await app.session.accessToken()).not.toBeNull();
  });

  it('trying again during a sign-in does not disturb it', async () => {
    serve();
    const app = await boot();
    network.on('POST /auth/login', () => ({ status: 200, body: pair('refresh-new') }));
    const release = hold('busy');
    const signingIn = app.session.signIn('rudo@example.com', 'x');
    await settle();
    const again = app.session.restore();
    await settle();
    release();
    await Promise.all([again, signingIn]);
    expect(user(app)).toEqual(ME);
    expect(secrets()).toContain('refresh-new');
    expect(user(await boot())).toEqual(ME);
  });

  it('signing out during a sign-in wins, at once and for good', async () => {
    const app = await signedIn();
    const seen: unknown[] = [];
    const release = hold('busy');
    const signingIn = app.session.signIn('rudo@example.com', 'x');
    await settle();
    const leaving = app.session.end();
    expect(user(app)).toBeNull();
    app.session.subscribe(() => seen.push(user(app)));
    release();
    await Promise.all([signingIn, leaving]);
    expect(seen.filter(Boolean)).toEqual([]);
    expect(await app.session.accessToken()).toBeNull();
    expect(secrets()).toBe('');
    expect(user(await boot())).toBeNull();
    // The old session and the new one.
    expect(network.sent('POST /auth/logout')).toHaveLength(2);
  });

  it('the end of the old session does not undo a sign-in', async () => {
    const app = await signedIn();
    network.on('GET /orgs', { status: 401 });
    let refuse = (): void => {};
    network.on('POST /auth/refresh', () => new Promise((r) => (refuse = () => r({ status: 401 }))));
    void app.session.api.orgs.list().catch(() => {});
    await settle();
    serve();
    const release = hold('busy');
    const signingIn = app.session.signIn('rudo@example.com', 'x');
    await settle();
    // The refusal is about the tokens from before.
    refuse();
    await settle();
    release();
    await signingIn;
    await settle();
    expect(user(app)).toEqual(ME);
    expect(secrets()).not.toBe('');
  });
});

describe('when the phone fails', () => {
  it('says that the user was signed out when only the tokens are lost', async () => {
    await score(await signedIn(), 2);
    secure.items.clear();
    const app = await boot();
    expect(app.session.state()).toMatchObject({
      user: null,
      expired: { unsent: 2, userId: ME.id },
    });
    expect((await boot()).session.state().expired).toMatchObject({ unsent: 2 });
  });

  it('keeps everything when SecureStore cannot be read, and tries again', async () => {
    await signedIn();
    secure.failReads = true;
    const app = await boot();
    expect(app.session.state()).toMatchObject({ user: null, unreadable: true });
    await app.session.restore();
    expect(app.session.state().unreadable).toBe(true);
    secure.failReads = false;
    await app.session.restore();
    expect(app.session.state()).toMatchObject({ user: ME, unreadable: false });
  });

  it('keeps the notice about unsent actions when another user signs in instead', async () => {
    await score(await signedIn(), 2);
    secure.failReads = true;
    const app = await boot();
    serve({ fixtures: [MATCH], me: FARAI });
    await app.session.signIn('farai@example.com', 'x');
    expect(app.session.state()).toMatchObject({
      user: FARAI,
      expired: { unsent: 2, userId: ME.id },
    });
  });

  it('starts even if old matches cannot be deleted', async () => {
    await signedIn();
    disk.broken = /DELETE FROM match_users/;
    expect(user(await boot())).toEqual(ME);
  });

  it('carries out every step of signing out, also after one failed, and reports it', async () => {
    const app = await signedIn();
    await score(app, 0);
    disk.broken = /DELETE FROM key_value/;
    network.requests.length = 0;
    await expect(app.session.end()).rejects.toThrow('disk I/O error');
    expect(user(app)).toBeNull();
    expect(secrets()).toBe('');
    expect(disk.dump()).not.toContain('Tino Banda');
    expect(network.sent('POST /auth/logout')).toHaveLength(1);
  });

  it('ends the session even if the unsent actions cannot be counted', async () => {
    const app = await signedIn();
    disk.broken = /COUNT/;
    network.on('GET /orgs', { status: 401 });
    network.on('POST /auth/refresh', { status: 401 });
    await app.session.api.orgs.list().catch(() => {});
    expect(user(app)).toBeNull();
    expect(app.session.state().expired).not.toBeNull();
  });

  it('signs nobody in when the profile cannot be saved', async () => {
    serve();
    const app = await boot();
    disk.broken = /INTO key_value.* profile/;
    await expect(app.session.signIn('a@b.c', 'x')).rejects.toThrow('disk I/O error');
    expect(user(app)).toBeNull();
    expect(secrets()).toBe('');
  });
});

describe('starting', () => {
  it('forgets old matches of every user, also when nobody is signed in', async () => {
    const app = await signedIn();
    const at = Date.now();
    await app.store.savePack('u9', ORG.id, pack(MATCH), { sentAt: at, receivedAt: at });
    await app.session.end();
    expect(disk.dump()).toContain('Tino Banda');
    jest.advanceTimersByTime(15 * 24 * 60 * MINUTE);
    await boot();
    expect(disk.dump()).not.toContain('Tino Banda');
  });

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
