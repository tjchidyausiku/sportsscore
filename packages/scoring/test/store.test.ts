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
      await before.store.savePack('u1', 'org', packOf(), time.quick());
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
    const time = phoneClock(SERVER_NOW);
    await store.savePack('u1', 'org', packOf(), time.quick());
    expect((await store.add('u1', 'match', goal())).opId).toMatch(/^[0-9a-f-]{36}$/);
    vi.stubGlobal('crypto', undefined);
    await expect(openStore(openDb())).rejects.toThrow(/newId/);
  });
});

describe('add and pending', () => {
  it('keeps operations in order, with an id and the time of the call', async () => {
    const { store, time } = await newStore(phoneClock(1_000));
    await store.savePack('u1', 'org', packOf(), time.quick());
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
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match'), time.quick());
    await store.savePack('u1', 'org', packOf('other'), time.quick());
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
    const { store, db, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    db.failOn('INSERT INTO ops');
    await expect(store.add('u1', 'match', goal())).rejects.toThrow(/full/);
    // And the store still works.
    await store.add('u1', 'match', goal());
    expect(await store.pending('match')).toHaveLength(1);
  });
});

describe('addAll', () => {
  it('saves several operations in order, or none of them', async () => {
    const time = phoneClock(SERVER_NOW);
    const ids = ['first', 'void', 'first', 'void', 'corrected'];
    const store = await openStore(openDb(), { now: time.now, newId: () => ids.shift() ?? newId() });
    await store.savePack('u1', 'org', packOf(), time.quick());
    const first = await store.add('u1', 'match', goal(1));
    const correction: NewOp[] = [
      { kind: 'void', eventOpId: first.opId },
      goal(1, { playerId: 'h2' }),
    ];
    // The database refuses the second one, whose id is taken.
    await expect(store.addAll('u1', 'match', correction)).rejects.toThrow(/UNIQUE/);
    expect(opIds(await store.pending('match'))).toEqual([first.opId]);

    const added = await store.addAll('u1', 'match', correction);
    expect(added.map((op) => op.kind)).toEqual(['void', 'event']);
    expect(await store.pending('match')).toEqual([first, ...added]);
  });

  it('keeps the time of an operation that was begun earlier', async () => {
    const { store, time } = await newStore(phoneClock(9_000));
    await store.savePack('u1', 'org', packOf(), time.quick());
    const op = await store.add('u1', 'match', { ...goal(1), at: 5_000 });
    expect(op.at).toBe(5_000);
    expect(await store.pending('match')).toEqual([op]);
  });
});

describe('settle', () => {
  it('a rejected operation leaves the queue, disappears from the score and is listed as a problem', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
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
      time.quick(),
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

  it('an accepted finish drops the refused ones before it, and nothing else', async () => {
    const { store, time } = await newStore();
    for (const id of ['match', 'other']) {
      await store.savePack('u1', 'org', packOf(id), time.quick());
    }
    const [early, wrong, good, late] = await store.addAll('u1', 'match', [
      { kind: 'finish' },
      goal(),
      { kind: 'finish' },
      { kind: 'finish' },
    ]);
    const elsewhere = await store.add('u1', 'other', { kind: 'finish' });
    if (!early || !wrong || !good || !late) throw new Error('not saved');
    await store.settle('other', rejected(elsewhere), null, time.quick());
    await store.settle('match', [...rejected(early), ...rejected(wrong)], null, time.quick());
    await store.settle('match', rejected(late), null, time.quick());
    expect(opIds(await store.problems('match'))).toEqual(opIds([early, wrong, late]));
    await store.settle('match', applied(good), stateOf(), time.quick());
    expect(opIds(await store.problems('match'))).toEqual(opIds([wrong, late]));
    expect(await store.problems('other')).toHaveLength(1);
  });

  it('saves the state and removes the operations together, or neither', async () => {
    const { store, db, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    const ops = [await store.add('u1', 'match', goal(1)), await store.add('u1', 'match', goal(2))];
    db.failOn('UPDATE matches SET state');
    const state = stateOf({ revision: 9 });
    await expect(store.settle('match', applied(...ops), state, time.quick())).rejects.toThrow(
      /full/,
    );
    expect(await store.pending('match')).toEqual(ops);
    expect((await store.pack('match'))?.state.revision).toBe(1);
  });

  it('never puts an older state over a newer one, and takes the later of two equal ones', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match', { revision: 5 }), time.quick());
    const op = await store.add('u1', 'match', goal());
    const held = (name: string) => ({ deviceId: 'phone', name });
    const at = (seconds: number) => iso(SERVER_NOW + seconds * 1_000);
    const holder = async () => (await store.pack('match'))?.state.clockPhone?.name;

    time.at += 1_000;
    await store.settle(
      'match',
      [],
      stateOf({ revision: 5, serverNow: at(9), clockPhone: held('A') }),
      time.quick(),
    );
    expect(await holder()).toBe('A');
    await store.settle(
      'match',
      [],
      stateOf({ revision: 5, serverNow: at(8), clockPhone: held('B') }),
      time.quick(),
    );
    expect(await holder()).toBe('A');
    // Older, but its answers still count.
    await store.settle(
      'match',
      applied(op),
      stateOf({ revision: 4, serverNow: at(99), clockPhone: held('C') }),
      time.quick(),
    );
    expect(await holder()).toBe('A');
    expect(await store.pending('match')).toEqual([]);
    await store.settle(
      'match',
      [],
      stateOf({ revision: 6, serverNow: at(1), clockPhone: held('D') }),
      time.quick(),
    );
    expect(await holder()).toBe('D');
  });

  it('ignores results for operations it does not have, also those of another match', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match'), time.quick());
    await store.savePack('u1', 'org', packOf('other'), time.quick());
    const other = await store.add('u1', 'other', goal());
    const unknown = { ...other, opId: newId() };
    await store.settle('match', [...applied(other), ...rejected(unknown)], stateOf(), time.quick());
    expect(await store.pending('other')).toEqual([other]);
    expect(await store.problems('match')).toEqual([]);
  });

  it('an outcome it does not know keeps the operation', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    const op = await store.add('u1', 'match', goal());
    await store.settle(
      'match',
      [{ opId: op.opId, outcome: 'later' as 'applied' }],
      stateOf(),
      time.quick(),
    );
    expect(await store.pending('match')).toEqual([op]);
  });

  it('adding while settling loses nothing and mixes nothing', async () => {
    const { store, db, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    const first = await store.add('u1', 'match', goal(1));
    db.failOn('UPDATE matches SET state');
    const settling = store.settle('match', applied(first), stateOf({ revision: 2 }), time.quick());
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
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match', { revision: 3 }), time.quick());
    const op = await store.add('u1', 'match', goal());
    await store.savePack('u1', 'org', packOf('match', { revision: 2, period: 0 }), time.quick());
    expect((await store.pack('match'))?.state).toMatchObject({ revision: 3, period: 1 });
    await store.savePack('u1', 'org', packOf('match', { revision: 4, period: 2 }), time.quick());
    expect((await store.pack('match'))?.state).toMatchObject({ revision: 4, period: 2 });
    expect(await store.pending('match')).toEqual([op]);
  });

  it('a pack that was overtaken by a sync still brings its squads', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    await store.settle(
      'match',
      [],
      stateOf({ revision: 7, serverNow: iso(SERVER_NOW + 9_000) }),
      time.quick(),
    );
    const later = packOf('match', { revision: 6, serverNow: iso(SERVER_NOW + 8_000) });
    const player = { playerId: 'h1', name: 'Home 1', shirtNumber: 1, position: null };
    later.squads.home = [player];
    await store.savePack('u1', 'org', later, time.quick());
    const pack = await store.pack('match');
    expect(pack?.squads.home).toEqual([player]);
    expect(pack?.state.revision).toBe(7);
    // But an older one does not take them away.
    await store.savePack('u1', 'org', packOf(), time.quick());
    expect((await store.pack('match'))?.squads.home).toEqual([player]);
  });

  it("lists a user's matches by kick-off", async () => {
    const { store, time } = await newStore();
    const at = (hours: number) => ({ kickoffAt: iso(SERVER_NOW + hours * HOUR) });
    await store.savePack('u1', 'org', packOf('late', {}, at(5)), time.quick());
    await store.savePack('u1', 'org', packOf('early', {}, at(1)), time.quick());
    await store.savePack('u2', 'org-2', packOf('theirs', {}, at(2)), time.quick());
    expect((await store.packs('u1')).map((p) => p.fixture.id)).toEqual(['early', 'late']);
    expect(await store.packs('u2')).toEqual([
      { ...packOf('theirs', {}, at(2)), orgId: 'org-2', serverAheadMs: 0 },
    ]);
    expect(await store.pack('nothing')).toBeNull();
  });
});

describe("the server's time", () => {
  /** A match whose clock started at `SERVER_NOW`, as the server tells it at `serverNow`. */
  const runningAt = (serverNow: number, revision = 1) =>
    stateOf({ revision, running: true, serverNow: iso(serverNow) });
  const packAt = (serverNow: number) => ({ ...packOf(), state: runningAt(serverNow) });

  async function started(phoneAheadMs = 0) {
    const setUp = await newStore(phoneClock(SERVER_NOW + phoneAheadMs));
    const { store, time } = setUp;
    /** Time played, in ms, as the phone shows it now. */
    const shown = async () => {
      const pack = (await store.pack('match')) as StoredPack;
      return clockAt(football, project(football, pack, []).clock, time.at).elapsedMs;
    };
    /** Saves the server's answer of `serverNow`, given how long each way took. */
    const exchange = async (serverNow: number, up: number, down: number, ahead = phoneAheadMs) => {
      const sentAt = serverNow + ahead - up;
      time.at = serverNow + ahead + down;
      const times = { sentAt, receivedAt: time.at };
      await store.settle('match', [], runningAt(serverNow), times);
    };
    return { ...setUp, shown, exchange };
  }

  it.each([0, 5 * HOUR, -5 * HOUR])(
    'an answer handled 20 minutes late does not set the clock back (phone ahead by %i ms)',
    async (ahead) => {
      const { store, time, shown, exchange } = await started(ahead);
      await store.savePack('u1', 'org', packAt(SERVER_NOW), {
        sentAt: time.at - 100,
        receivedAt: time.at + 100,
      });
      // The answer of minute 10 is only handled in minute 30: the phone was asleep.
      await exchange(SERVER_NOW + 10 * MINUTE, 100, 20 * MINUTE);
      expect(await shown()).toBe(30 * MINUTE);
    },
  );

  it('a better exchange also corrects a match saved after a slow one', async () => {
    const { store, time, shown } = await started();
    await store.savePack('u1', 'org', packAt(SERVER_NOW), {
      sentAt: SERVER_NOW,
      receivedAt: SERVER_NOW + 20 * MINUTE,
    });
    time.at = SERVER_NOW + 30 * MINUTE;
    // All that is known is that it lies between 10 and 30 minutes.
    expect(await shown()).toBe(20 * MINUTE);
    const other = packOf('other', { serverNow: iso(time.at) });
    await store.savePack('u1', 'org', other, time.quick());
    expect(await shown()).toBe(30 * MINUTE);
  });

  it('is kept when the app closes', async () => {
    const { store, db, time } = await started(HOUR);
    await store.savePack('u1', 'org', packAt(SERVER_NOW), time.quick());
    const again = await openStore(db, { newId });
    expect((await again.pack('match'))?.serverAheadMs).toBe(-HOUR);
  });

  it("a change of the phone's clock during the match is corrected by the next exchange", async () => {
    for (const change of [2 * HOUR, -2 * HOUR, 10_000]) {
      const { store, time, shown, exchange } = await started();
      await store.savePack('u1', 'org', packAt(SERVER_NOW), time.quick());
      await exchange(SERVER_NOW + 10 * MINUTE, 200, 200, change);
      expect(await shown(), `changed by ${change}`).toBe(10 * MINUTE + 200);
    }
  });

  it("a phone's clock set back during a request leaves a usable time", async () => {
    const { store, time, shown } = await started();
    await store.savePack('u1', 'org', packAt(SERVER_NOW), time.quick());
    const serverNow = SERVER_NOW + 10 * MINUTE;
    time.at = serverNow - HOUR + 300;
    const times = { sentAt: serverNow - 100, receivedAt: time.at };
    await store.settle('match', [], runningAt(serverNow), times);
    // Only when it arrived is known in the clock's present time.
    expect(await shown()).toBe(10 * MINUTE);
  });

  it('many exchanges do not make the clock jump back and forth', async () => {
    const { store, time, shown, exchange } = await started(3 * HOUR);
    await store.savePack('u1', 'org', packAt(SERVER_NOW), {
      sentAt: time.at - 400,
      receivedAt: time.at + 400,
    });
    let error = 400;
    let last = 0;
    for (let i = 1; i <= 200; i++) {
      // Slow one way, then the other, by up to 9 seconds.
      const [up, down] = i % 2 ? [50 + ((i * 977) % 9_000), 40] : [40, 50 + ((i * 613) % 9_000)];
      await exchange(SERVER_NOW + i * 10_000, up, down);
      const off = Math.abs((await shown()) - (i * 10_000 + down));
      expect(off).toBeLessThanOrEqual(error);
      error = off;
      expect(await shown()).toBeGreaterThan(last);
      last = await shown();
    }
    expect(error).toBeLessThanOrEqual(5);
  });
});

describe('discardUnsent', () => {
  it("deletes one user's unsent operations, and nothing else", async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match'), time.quick());
    await store.savePack('u1', 'org', packOf('other'), time.quick());
    const bad = await store.add('u1', 'match', goal());
    await store.settle('match', rejected(bad), stateOf(), time.quick());
    await store.add('u1', 'match', goal());
    await store.add('u1', 'other', goal());
    const theirs = await store.add('u2', 'match', goal());
    await store.discardUnsent('u1');
    expect(await store.unsentCount('u1')).toBe(0);
    expect(await store.pending('match')).toEqual([theirs]);
    expect(opIds(await store.problems('match'))).toEqual([bad.opId]);
    expect(await store.packs('u1')).toHaveLength(2);
  });
});

describe('purge', () => {
  it('keeps matches with unsent operations or problems, whoever has them', async () => {
    const { store, time } = await newStore();
    for (const id of ['done', 'unsent', 'problem', 'shared']) {
      await store.savePack('u1', 'org', packOf(id), time.quick());
    }
    await store.savePack('u2', 'org', packOf('shared'), time.quick());
    await store.add('u2', 'unsent', goal());
    const bad = await store.add('u2', 'problem', goal());
    await store.settle('problem', rejected(bad), stateOf(), time.quick());
    time.at += 14 * DAY;
    await store.savePack('u1', 'org', packOf('fresh'), time.quick());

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

  it('without a user clears the old matches of everybody', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('one'), time.quick());
    await store.savePack('u2', 'org', packOf('two'), time.quick());
    await store.savePack('u2', 'org', packOf('unsent'), time.quick());
    await store.add('u2', 'unsent', goal());
    time.at += 14 * DAY + 1;
    await store.savePack('u2', 'org', packOf('fresh'), time.quick());
    await store.purge(null, 14);
    expect(await store.pack('one')).toBeNull();
    expect(await store.pack('two')).toBeNull();
    const left = (await store.packs('u2')).map((p) => p.fixture.id).sort();
    expect(left).toEqual(['fresh', 'unsent']);
    expect(await store.pending('unsent')).toHaveLength(1);
  });

  it('a match that was scored lately counts as touched', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    time.at += 10 * DAY;
    const op = await store.add('u1', 'match', { kind: 'finish' } satisfies NewOp);
    await store.settle('match', applied(op), stateOf({ revision: 2 }), time.quick());
    time.at += 10 * DAY;
    await store.purge('u1', 14);
    expect(await store.pack('match')).not.toBeNull();
  });
});
