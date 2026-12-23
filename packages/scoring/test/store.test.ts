import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScoringOp } from '@ss/sdk';
import { football } from '@ss/sports';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clockAt, openStore, project, type NewOp, type StoredPack } from '../src';
import {
  clock,
  DAY,
  eventOf,
  goal,
  HOUR,
  iso,
  MINUTE,
  newId,
  newStore,
  packOf,
  phoneClock,
  SERVER_NOW,
  stateOf,
} from './fixtures';
import { openDb } from './sqlite';

const applied = (...ops: ScoringOp[]) =>
  ops.map((o) => ({ opId: o.opId, outcome: 'applied' as const }));
const rejected = (op: ScoringOp, error = 'results.eventNotFound') => [
  { opId: op.opId, outcome: 'rejected' as const, error },
];
const opIds = (ops: { opId: string }[]) => ops.map((o) => o.opId);

describe('openStore', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('closing and reopening the database keeps the clock and every operation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ss-scoring-'));
    try {
      const path = join(dir, 'match.db');
      // This phone's clock is 5 hours slow.
      const time = phoneClock(SERVER_NOW - 5 * HOUR);
      const before = await newStore(time, openDb(path));
      await before.store.savePack('u1', 'org', packOf());
      const started = await before.store.add('u1', 'match', clock());
      time.at += 12 * MINUTE;
      const scored = await before.store.add('u1', 'match', goal(12));
      before.db.close();

      time.at += 20 * MINUTE;
      const after = await newStore(time, openDb(path));
      const pending = await after.store.pending('match');
      expect(pending).toEqual([started, scored]);
      const m = project(football, (await after.store.pack('match')) as StoredPack, pending);
      expect(m.score).toEqual({ home: 1, away: 0 });
      expect(clockAt(football, m.clock, time.now()).label).toBe('32:00');
      after.db.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('refuses a database of a newer version of the app and leaves it alone', async () => {
    const db = openDb();
    await db.execAsync('PRAGMA user_version = 99');
    await expect(openStore(db, { newId })).rejects.toThrow(/newer version/);
    expect(await db.getAllAsync('SELECT name FROM sqlite_master', [])).toEqual([]);
    expect(await db.getFirstAsync('PRAGMA user_version', [])).toEqual({ user_version: 99 });
  });

  it('a failed upgrade leaves nothing half done, and works the next time', async () => {
    const db = openDb();
    db.failOn('user_version = 1');
    await expect(openStore(db, { newId })).rejects.toThrow(/full/);
    expect(await db.getAllAsync('SELECT name FROM sqlite_master', [])).toEqual([]);
    const store = await openStore(db, { newId });
    expect(await store.unsentCount('u1')).toBe(0);
  });

  it("makes ids with the platform's crypto, and says so when there is none", async () => {
    const store = await openStore(openDb());
    await store.savePack('u1', 'org', packOf());
    expect((await store.add('u1', 'match', goal())).opId).toMatch(/^[0-9a-f-]{36}$/);
    vi.stubGlobal('crypto', undefined);
    await expect(openStore(openDb())).rejects.toThrow(/newId/);
  });
});

describe('add and pending', () => {
  it('keeps operations in order, with an id and the time of the call', async () => {
    const { store, time } = await newStore(phoneClock(1_000));
    await store.savePack('u1', 'org', packOf());
    const adding = [1, 2, 3].map((minute) => {
      time.at = minute * 1_000 + 0.5;
      return store.add('u1', 'match', goal(minute));
    });
    const ops = await Promise.all(adding);
    expect(ops.map((o) => o.at)).toEqual([1_000, 2_000, 3_000]);
    expect(new Set(opIds(ops)).size).toBe(3);
    expect(await store.pending('match')).toEqual(ops);
  });

  it('refuses a match that is not on the phone', async () => {
    const { store } = await newStore();
    await expect(store.add('u1', 'match', goal())).rejects.toThrow(/not saved/);
  });

  it("counts each user's own unsent operations, and lists everybody's for the match", async () => {
    const { store } = await newStore();
    await store.savePack('u1', 'org', packOf('match'));
    await store.savePack('u1', 'org', packOf('other'));
    const a = await store.add('u1', 'match', goal());
    const b = await store.add('u2', 'match', goal());
    await store.add('u1', 'other', goal());
    expect(await store.unsentCount('u1')).toBe(2);
    expect(await store.unsentCount('u2')).toBe(1);
    expect(await store.unsentCount('u3')).toBe(0);
    expect(opIds(await store.pending('match'))).toEqual(opIds([a, b]));
    expect(opIds(await store.pending('match', 'u2'))).toEqual([b.opId]);
  });

  it('an operation that could not be saved is not reported as saved', async () => {
    const { store, db } = await newStore();
    await store.savePack('u1', 'org', packOf());
    db.failOn('INSERT INTO ops');
    await expect(store.add('u1', 'match', goal())).rejects.toThrow(/full/);
    // And the store still works.
    await store.add('u1', 'match', goal());
    expect(await store.pending('match')).toHaveLength(1);
  });
});

describe('settle', () => {
  it('a rejected operation leaves the queue, disappears from the score and is listed as a problem', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf());
    const good = await store.add('u1', 'match', goal(1));
    const bad = await store.add('u1', 'match', goal(2, { playerId: 'gone' }));
    const show = async () =>
      project(football, (await store.pack('match')) as StoredPack, await store.pending('match'))
        .score;
    expect(await show()).toEqual({ home: 2, away: 0 });
    time.at += MINUTE;
    await store.settle(
      'match',
      [...applied(good), ...rejected(bad, 'players.notFound')],
      stateOf({ revision: 2, homeScore: 1, events: [eventOf(1, { clientId: good.opId })] }),
    );
    expect(await store.pending('match')).toEqual([]);
    expect(await show()).toEqual({ home: 1, away: 0 });
    expect(await store.problems('match')).toEqual([
      {
        opId: bad.opId,
        userId: 'u1',
        orgId: 'org',
        fixtureId: 'match',
        op: bad,
        error: 'players.notFound',
        rejectedAt: time.at,
      },
    ]);
    await store.dismissProblem(bad.opId);
    expect(await store.problems('match')).toEqual([]);
  });

  it('saves the state and removes the operations together, or neither', async () => {
    const { store, db } = await newStore();
    await store.savePack('u1', 'org', packOf());
    const ops = [await store.add('u1', 'match', goal(1)), await store.add('u1', 'match', goal(2))];
    db.failOn('UPDATE matches SET state');
    const state = stateOf({ revision: 9 });
    await expect(store.settle('match', applied(...ops), state)).rejects.toThrow(/full/);
    expect(await store.pending('match')).toEqual(ops);
    expect((await store.pack('match'))?.state.revision).toBe(1);
  });

  it('never puts an older state over a newer one, and takes the later of two equal ones', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match', { revision: 5 }));
    const op = await store.add('u1', 'match', goal());
    const held = (name: string) => ({ deviceId: 'phone', name });
    const at = (seconds: number) => iso(SERVER_NOW + seconds * 1_000);
    const holder = async () => (await store.pack('match'))?.state.holder?.name;

    time.at += 1_000;
    await store.settle('match', [], stateOf({ revision: 5, serverNow: at(9), holder: held('A') }));
    expect(await holder()).toBe('A');
    expect((await store.pack('match'))?.receivedAt).toBe(time.at);
    await store.settle('match', [], stateOf({ revision: 5, serverNow: at(8), holder: held('B') }));
    expect(await holder()).toBe('A');
    // Older, but its answers still count.
    await store.settle(
      'match',
      applied(op),
      stateOf({ revision: 4, serverNow: at(99), holder: held('C') }),
    );
    expect(await holder()).toBe('A');
    expect(await store.pending('match')).toEqual([]);
    await store.settle('match', [], stateOf({ revision: 6, serverNow: at(1), holder: held('D') }));
    expect(await holder()).toBe('D');
  });

  it('ignores results for operations it does not have, also those of another match', async () => {
    const { store } = await newStore();
    await store.savePack('u1', 'org', packOf('match'));
    await store.savePack('u1', 'org', packOf('other'));
    const other = await store.add('u1', 'other', goal());
    const unknown = { ...other, opId: newId() };
    await store.settle('match', [...applied(other), ...rejected(unknown)], stateOf());
    expect(await store.pending('other')).toEqual([other]);
    expect(await store.problems('match')).toEqual([]);
  });

  it('an outcome it does not know keeps the operation', async () => {
    const { store } = await newStore();
    await store.savePack('u1', 'org', packOf());
    const op = await store.add('u1', 'match', goal());
    await store.settle('match', [{ opId: op.opId, outcome: 'later' as 'applied' }], stateOf());
    expect(await store.pending('match')).toEqual([op]);
  });

  it('adding while settling loses nothing and mixes nothing', async () => {
    const { store, db } = await newStore();
    await store.savePack('u1', 'org', packOf());
    const first = await store.add('u1', 'match', goal(1));
    db.failOn('UPDATE matches SET state');
    const settling = store.settle('match', applied(first), stateOf({ revision: 2 }));
    const adding = store.add('u1', 'match', goal(2));
    const reading = store.pending('match');
    await expect(settling).rejects.toThrow(/full/);
    const second = await adding;
    // The failed transaction took neither operation with it, and nobody saw it half done.
    expect(await reading).toEqual([first, second]);
    expect(await store.pending('match')).toEqual([first, second]);
  });
});

describe('packs', () => {
  it('saving a pack keeps pending operations and a newer state', async () => {
    const { store } = await newStore();
    await store.savePack('u1', 'org', packOf('match', { revision: 3 }));
    const op = await store.add('u1', 'match', goal());
    await store.savePack('u1', 'org', packOf('match', { revision: 2, period: 0 }));
    expect((await store.pack('match'))?.state).toMatchObject({ revision: 3, period: 1 });
    await store.savePack('u1', 'org', packOf('match', { revision: 4, period: 2 }));
    expect((await store.pack('match'))?.state).toMatchObject({ revision: 4, period: 2 });
    expect(await store.pending('match')).toEqual([op]);
  });

  it('a pack that was overtaken by a sync still brings its squads', async () => {
    const { store } = await newStore();
    await store.savePack('u1', 'org', packOf());
    await store.settle('match', [], stateOf({ revision: 7, serverNow: iso(SERVER_NOW + 9_000) }));
    const later = packOf('match', { revision: 6, serverNow: iso(SERVER_NOW + 8_000) });
    const player = { playerId: 'h1', name: 'Home 1', shirtNumber: 1, position: null };
    later.squads.home = [player];
    await store.savePack('u1', 'org', later);
    const pack = await store.pack('match');
    expect(pack?.squads.home).toEqual([player]);
    expect(pack?.state.revision).toBe(7);
    // But an older one does not take them away.
    await store.savePack('u1', 'org', packOf());
    expect((await store.pack('match'))?.squads.home).toEqual([player]);
  });

  it("lists a user's matches by kick-off", async () => {
    const { store, time } = await newStore();
    const at = (hours: number) => ({ kickoffAt: iso(SERVER_NOW + hours * HOUR) });
    await store.savePack('u1', 'org', packOf('late', {}, at(5)));
    await store.savePack('u1', 'org', packOf('early', {}, at(1)));
    await store.savePack('u2', 'org-2', packOf('theirs', {}, at(2)));
    expect((await store.packs('u1')).map((p) => p.fixture.id)).toEqual(['early', 'late']);
    expect(await store.packs('u2')).toEqual([
      { ...packOf('theirs', {}, at(2)), orgId: 'org-2', receivedAt: time.at },
    ]);
    expect(await store.pack('nothing')).toBeNull();
  });
});

describe('purge', () => {
  it('keeps matches with unsent operations or problems, whoever has them', async () => {
    const { store, time } = await newStore();
    for (const id of ['done', 'unsent', 'problem', 'shared']) {
      await store.savePack('u1', 'org', packOf(id));
    }
    await store.savePack('u2', 'org', packOf('shared'));
    await store.add('u2', 'unsent', goal());
    const bad = await store.add('u2', 'problem', goal());
    await store.settle('problem', rejected(bad), stateOf());
    time.at += 14 * DAY;
    await store.savePack('u1', 'org', packOf('fresh'));

    const ids = async (user: string) => (await store.packs(user)).map((p) => p.fixture.id).sort();
    await store.purge('u1', 14);
    expect(await ids('u1')).toEqual(['done', 'fresh', 'problem', 'shared', 'unsent']);
    time.at += 1;
    await store.purge('u1', 14);
    expect(await ids('u1')).toEqual(['fresh', 'problem', 'unsent']);
    expect(await store.pack('done')).toBeNull();
    // Another user's list is not this user's to clear.
    expect(await ids('u2')).toEqual(['shared']);
    expect(await store.pending('unsent')).toHaveLength(1);
    expect(await store.problems('problem')).toHaveLength(1);
  });

  it('a match that was scored lately counts as touched', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf());
    time.at += 10 * DAY;
    const op = await store.add('u1', 'match', { kind: 'finish' } satisfies NewOp);
    await store.settle('match', applied(op), stateOf({ revision: 2 }));
    time.at += 10 * DAY;
    await store.purge('u1', 14);
    expect(await store.pack('match')).not.toBeNull();
  });
});
