import type { Follow } from '@ss/sdk';
import { boot } from '@/boot';
import { MAX_FOLLOWS, TooManyFollows } from '@/fan/follows';
import { serveDevices } from './fan-server';
import { disk, network, secure } from './fakes';
import { serve } from './server';

const SEND = 'PUT /devices/me/follows';
const REGISTER = 'POST /devices';
const team = (targetId: string, slug = 'harare'): Follow => ({ slug, kind: 'TEAM', targetId });
const bodies = () => network.sent(SEND).map((r) => (r.body as { follows: Follow[] }).follows);
const settle = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

/** The app started, as far as fans are concerned. */
async function start() {
  const app = await boot();
  app.fan.start('en');
  await settle();
  return app;
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-23T12:00:00.000Z') });
});

it('saves a follow on the phone first, and sends it after', async () => {
  serveDevices();
  let answer = (): void => {};
  const normal = network.routes.get(SEND);
  network.on(SEND, async (request) => {
    await new Promise<void>((r) => (answer = r));
    return normal!(request);
  });
  const { fan } = await start();
  await fan.follows.toggle(team('t1'));
  expect(fan.follows.state().follows).toEqual([team('t1')]);
  expect(disk.dump()).toContain('t1');
  await settle();
  expect(bodies()).toEqual([[team('t1')]]);
  answer();
  await settle();
  expect((await start()).fan.follows.state().follows).toEqual([team('t1')]);
  expect(bodies()).toHaveLength(1);
});

it('registers the phone at the first follow, not at the start', async () => {
  const phones = serveDevices();
  const { fan, kv } = await start();
  expect(network.requests).toEqual([]);
  await expect(fan.device.credential()).resolves.toBeNull();
  await fan.follows.toggle(team('t1'));
  await settle();
  expect(network.sent(REGISTER)).toMatchObject([
    { body: { platform: 'ios', locale: 'en' }, token: null, device: null },
  ]);
  expect(network.sent(SEND)[0]).toMatchObject({ device: 'phone1.secret1', token: null });
  expect(phones.known.get('phone1.secret1')).toEqual([team('t1')]);
  // Another thing than the id for scoring, and only in SecureStore.
  expect(await kv.get('deviceId')).not.toBe('phone1');
  expect(disk.dump()).not.toContain('secret1');
  expect([...secure.items.values()].join()).toContain('phone1.secret1');
});

it('never takes a shorter answer for the list, nor sends it back', async () => {
  serveDevices((slug) => slug !== 'hidden');
  const { fan } = await start();
  await fan.follows.toggle(team('t1', 'hidden'));
  await fan.follows.toggle(team('t2'));
  await settle();
  await fan.follows.toggle(team('t3'));
  await settle();
  const all = [team('t1', 'hidden'), team('t2'), team('t3')];
  expect(fan.follows.state().follows).toEqual(all);
  expect(bodies().at(-1)).toEqual(all);
});

it('sends a list of which the server left something out again at the next start', async () => {
  let shown = false;
  const phones = serveDevices(() => shown);
  const { fan } = await start();
  await fan.follows.toggle(team('t1'));
  await settle();
  expect(phones.known.get('phone1.secret1')).toEqual([]);
  await settle(10 * 60_000);
  const before = bodies().length;
  shown = true;
  await start();
  expect(bodies()).toHaveLength(before + 1);
  expect(phones.known.get('phone1.secret1')).toEqual([team('t1')]);
});

it('registers once more when the server no longer knows the phone, and sends all again', async () => {
  const phones = serveDevices();
  const { fan } = await start();
  await fan.follows.toggle(team('t1'));
  await settle();
  phones.known.clear();
  await fan.follows.toggle(team('t2'));
  await settle();
  expect(network.sent(REGISTER)).toHaveLength(2);
  expect(phones.known.get('phone2.secret2')).toEqual([team('t1'), team('t2')]);
  expect([...secure.items.values()].join()).not.toContain('secret1');
});

it('gives up for now when the server refuses the new phone too', async () => {
  serveDevices();
  network.on(SEND, { status: 401, body: { message: 'devices.unauthorized' } });
  const { fan } = await start();
  await fan.follows.toggle(team('t1'));
  await settle(20_000);
  expect(network.sent(REGISTER)).toHaveLength(2);
  expect(network.sent(SEND)).toHaveLength(2);
  expect(fan.follows.state().follows).toEqual([team('t1')]);
});

it('ends with the last list on the server, one request at a time', async () => {
  const phones = serveDevices();
  const normal = network.routes.get(SEND);
  let running = 0;
  let most = 0;
  network.on(SEND, async (request) => {
    most = Math.max(most, ++running);
    // The first takes longest.
    await new Promise((r) => setTimeout(r, 5000 / network.sent(SEND).length));
    running -= 1;
    return normal!(request);
  });
  const { fan } = await start();
  await Promise.all([
    fan.follows.toggle(team('t1')),
    fan.follows.toggle(team('t2')),
    fan.follows.toggle(team('t1')),
  ]);
  expect(fan.follows.state().follows).toEqual([team('t2')]);
  await settle(1000);
  await fan.follows.toggle(team('t3'));
  await settle(30_000);
  expect(most).toBe(1);
  expect(phones.known.get('phone1.secret1')).toEqual([team('t2'), team('t3')]);
  expect(network.sent(REGISTER)).toHaveLength(1);
});

describe('what could not be sent', () => {
  async function unsent() {
    network.down = true;
    const app = await start();
    await app.fan.follows.toggle(team('t1'));
    await settle(8000);
    network.requests.length = 0;
    network.down = false;
    return app;
  }

  it('is not tried in a tight loop', async () => {
    serveDevices();
    network.on(SEND, { status: 503 });
    const { fan } = await start();
    await fan.follows.toggle(team('t1'));
    await settle(10 * 60_000);
    expect(network.sent(SEND).length).toBeGreaterThan(1);
    expect(network.sent(SEND).length).toBeLessThan(6);
  });

  it('is sent when the connection returns', async () => {
    const phones = serveDevices();
    const { fan } = await unsent();
    fan.connected();
    await settle();
    expect([...phones.known.values()]).toEqual([[team('t1')]]);
  });

  it('is sent when the app comes to the front', async () => {
    const phones = serveDevices();
    const { fan } = await unsent();
    fan.back();
    fan.front();
    await settle();
    expect([...phones.known.values()]).toEqual([[team('t1')]]);
  });

  it('is sent at the next start', async () => {
    const phones = serveDevices();
    await unsent();
    await start();
    expect([...phones.known.values()]).toEqual([[team('t1')]]);
  });

  it('waits after "too many requests", whatever happens', async () => {
    serveDevices();
    network.on(SEND, { status: 429, body: { message: 'rate.limited' } });
    const { fan } = await start();
    await fan.follows.toggle(team('t1'));
    await settle(10_000);
    expect(network.sent(SEND)).toHaveLength(1);
    fan.connected();
    fan.back();
    fan.front();
    await fan.follows.toggle(team('t2'));
    await settle(10_000);
    expect(network.sent(SEND)).toHaveLength(1);
    serveDevices();
    network.on(SEND, ({ body }) => ({ status: 200, body: (body as { follows: [] }).follows }));
    await settle(60_000);
    expect(bodies().at(-1)).toEqual([team('t1'), team('t2')]);
  });
});

it('takes 200 follows and no more, and the 201st changes nothing', async () => {
  serveDevices();
  const { fan } = await start();
  await fan.follows.change(Array.from({ length: MAX_FOLLOWS }, (_, i) => team(`t${i}`)));
  await expect(fan.follows.toggle(team('more'))).rejects.toBeInstanceOf(TooManyFollows);
  expect(fan.follows.state().follows).toHaveLength(200);
  await fan.follows.toggle(team('t0'));
  await fan.follows.toggle(team('more'));
  expect(fan.follows.state().follows).toHaveLength(200);
});

it('says so when the phone cannot save it, and follows nothing', async () => {
  serveDevices();
  const { fan } = await start();
  disk.broken = /INTO key_value.* follows/;
  await expect(fan.follows.toggle(team('t1'))).rejects.toThrow();
  await settle();
  expect(fan.follows.state().follows).toEqual([]);
  expect(network.requests).toEqual([]);
  disk.broken = null;
  await fan.follows.toggle(team('t2'));
  expect(fan.follows.state().follows).toEqual([team('t2')]);
});

it('does not register a second time because the keychain cannot be read now', async () => {
  const phones = serveDevices();
  await (await start()).fan.follows.toggle(team('t1'));
  await settle();
  secure.failReads = true;
  const { fan } = await start();
  await fan.follows.toggle(team('t2'));
  await settle(5000);
  expect(phones.registered).toBe(1);
  secure.failReads = false;
  fan.connected();
  await settle();
  expect(phones.registered).toBe(1);
  expect(phones.known.get('phone1.secret1')).toEqual([team('t1'), team('t2')]);
});

it('keeps a new credential that could not be saved, and saves it later', async () => {
  serveDevices();
  secure.failWrites = true;
  const { fan } = await start();
  await fan.follows.toggle(team('t1'));
  await settle();
  await fan.follows.toggle(team('t2'));
  await settle();
  expect(network.sent(REGISTER)).toHaveLength(1);
  secure.failWrites = false;
  fan.back();
  fan.front();
  await settle();
  expect([...secure.items.values()].join()).toContain('phone1.secret1');
});

it('counts a damaged list as none', async () => {
  serveDevices();
  await (await start()).fan.follows.toggle(team('t1'));
  await settle();
  const db = disk.raw('app.db');
  for (const value of ['{"list":[', '{"list":[null,{"slug":"x"},7]}', '"x"']) {
    db.prepare("UPDATE key_value SET value = ? WHERE key = 'follows'").run(value);
    expect((await start()).fan.follows.state().follows).toEqual([]);
  }
});

it('tells the server when the app was installed again and follows nothing any more', async () => {
  const phones = serveDevices();
  await (await start()).fan.follows.toggle(team('t1'));
  await settle();
  // iOS keeps the keychain of an app that was deleted.
  disk.raw('app.db').exec('DELETE FROM key_value');
  await start();
  await settle();
  expect(phones.known.get('phone1.secret1')).toEqual([]);
});

it('stays as it is when a scorer signs in or out', async () => {
  serve();
  serveDevices();
  const { fan, session } = await start();
  await fan.follows.toggle(team('t1'));
  await settle();
  await session.signIn('rudo@example.com', 'correct horse');
  await session.end();
  await settle();
  expect(fan.follows.state().follows).toEqual([team('t1')]);
  expect(await fan.device.credential()).toBe('phone1.secret1');
  expect((await start()).fan.follows.state().follows).toEqual([team('t1')]);
});

it('registers and sends again on a new phone that was restored from a backup', async () => {
  const phones = serveDevices();
  await (await start()).fan.follows.toggle(team('t1'));
  await settle();
  // app.db comes along; what is only for this phone does not.
  secure.items.clear();
  await start();
  await settle();
  expect(phones.registered).toBe(2);
  expect(phones.known.get('phone2.secret2')).toEqual([team('t1')]);
});

it('does not take an unreadable keychain at the start for a lost credential', async () => {
  const phones = serveDevices();
  await (await start()).fan.follows.toggle(team('t1'));
  await settle();
  secure.failReads = true;
  const { fan } = await start();
  await settle();
  secure.failReads = false;
  fan.connected();
  await settle();
  expect(phones.registered).toBe(1);
});
