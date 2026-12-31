import { boot, type Booted } from '@/boot';
import { disk, network, secure } from './fakes';
import { fixture, ME, ORG, pack, serve } from './server';

const MATCH = fixture('f1', 'Dynamos', 'CAPS', '2026-12-23T13:00:00.000Z');
const OTHER = fixture('f2', 'Ngezi', 'Triangle', '2026-12-23T13:00:00.000Z');
const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';
const idOf = (app: Booted) => app.kv.get<string>('deviceId');
const isId = /^[0-9a-f-]{36}$/;

/** Signed in, with both matches saved, and one action logged for the first. */
async function used(): Promise<Booted> {
  serve({ fixtures: [MATCH, OTHER] });
  const app = await boot();
  await app.session.signIn('rudo@example.com', 'correct horse');
  const at = Date.now();
  for (const match of [MATCH, OTHER]) {
    await app.store.savePack(ME.id, ORG.id, pack(match), { sentAt: at, receivedAt: at });
  }
  await app.store.add(ME.id, MATCH.id, { kind: 'finish' });
  return app;
}
/** The databases come from a backup of another phone. SecureStore never does. */
const restoredElsewhere = () => secure.items.clear();
const saved = async (app: Booted) =>
  Promise.all([MATCH, OTHER].map(async ({ id }) => (await app.store.pack(id, ME.id)) !== null));

beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-23T12:00:00.000Z') }));
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe("the phone's id for scoring", () => {
  it('stays the same on this phone, and so does all that is saved', async () => {
    const id = await idOf(await used());
    expect(id).toMatch(isId);
    const again = await boot();
    expect(await idOf(again)).toBe(id);
    expect(await saved(again)).toEqual([true, true]);
  });

  it('is a new one on a phone that got a backup of another, without its saved matches', async () => {
    const before = await used();
    const id = await idOf(before);
    const [op] = await before.store.pending(MATCH.id);
    restoredElsewhere();
    const app = await boot();
    const fresh = await idOf(app);
    expect(fresh).toMatch(isId);
    expect(fresh).not.toBe(id);
    // What was not sent stays: its id makes sending it from both phones harmless.
    expect(await saved(app)).toEqual([true, false]);
    expect(await app.store.pending(MATCH.id)).toEqual([op]);
    // From here on it is this phone's own.
    expect(await idOf(await boot())).toBe(fresh);
    await app.session.signIn('rudo@example.com', 'correct horse');
    await app.scoring.sync(MATCH.id);
    expect(network.sent(SYNC).map((r) => (r.body as { deviceId: string }).deviceId)).toEqual([
      fresh,
    ]);
  });

  it('is new also when this phone had the app before the backup came', async () => {
    const id = await idOf(await used());
    for (const [key, value] of secure.items) {
      if (value.includes(id ?? '')) secure.items.set(key, 'of-the-app-that-was-here');
    }
    const app = await boot();
    expect(await idOf(app)).not.toBe(id);
    expect(await saved(app)).toEqual([true, false]);
  });

  it('is kept while SecureStore cannot be read, and looked at again at the next start', async () => {
    const id = await idOf(await used());
    const locked = async () => {
      secure.failReads = true;
      const app = await boot();
      secure.failReads = false;
      return app;
    };
    const app = await locked();
    expect(await idOf(app)).toBe(id);
    expect(await saved(app)).toEqual([true, true]);
    restoredElsewhere();
    expect(await idOf(await locked())).toBe(id);
    expect(await idOf(await boot())).not.toBe(id);
  });

  it('is not taken for a copy when SecureStore could not be written before', async () => {
    secure.failWrites = true;
    const id = await idOf(await boot());
    secure.failWrites = false;
    expect(await idOf(await boot())).toBe(id);
    // Now it is marked.
    restoredElsewhere();
    expect(await idOf(await boot())).not.toBe(id);
  });

  it('works for a new install that finds the mark of the one before', async () => {
    const before = await idOf(await used());
    // iOS deletes the files of an app, but not what it has in the keychain.
    disk.wipe();
    const app = await used();
    const id = await idOf(app);
    expect(id).not.toBe(before);
    const again = await boot();
    expect(await idOf(again)).toBe(id);
    expect(await saved(again)).toEqual([true, true]);
  });

  it('is new even when the saved matches cannot be deleted, which is tried again', async () => {
    const id = await idOf(await used());
    restoredElsewhere();
    disk.broken = /DELETE FROM match/;
    const app = await boot();
    disk.broken = null;
    expect(await idOf(app)).not.toBe(id);
    expect(await saved(app)).toEqual([true, true]);
    expect(await saved(await boot())).toEqual([true, false]);
  });
});
