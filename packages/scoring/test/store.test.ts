import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScoringOp, SideKey } from '@ss/sdk';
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

/** The tables as version 1 of the app made them. */
const VERSION_1 = `
  CREATE TABLE matches (fixture_id TEXT PRIMARY KEY NOT NULL, org_id TEXT NOT NULL,
    info TEXT NOT NULL, info_at INTEGER NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL,
    state_at INTEGER NOT NULL, touched_at INTEGER NOT NULL);
  CREATE TABLE server_clock (id INTEGER PRIMARY KEY CHECK (id = 1), min_ahead INTEGER NOT NULL,
    max_ahead INTEGER NOT NULL);
  CREATE TABLE match_users (user_id TEXT NOT NULL, fixture_id TEXT NOT NULL,
    PRIMARY KEY (user_id, fixture_id));
  CREATE TABLE ops (seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL, org_id TEXT NOT NULL, fixture_id TEXT NOT NULL, op TEXT NOT NULL);
  CREATE INDEX ops_by_fixture ON ops (fixture_id, seq);
  CREATE TABLE problems (seq INTEGER PRIMARY KEY NOT NULL, op_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL, org_id TEXT NOT NULL, fixture_id TEXT NOT NULL, op TEXT NOT NULL,
    error TEXT NOT NULL, rejected_at INTEGER NOT NULL);
  CREATE INDEX problems_by_fixture ON problems (fixture_id, seq);`;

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
      const m = project(football, (await after.store.pack('match', 'u1')) as StoredPack, pending);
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

  it('a database of version 1 with unsent operations is upgraded and keeps them', async () => {
    const db = openDb();
    await db.execAsync(VERSION_1);
    const op = { ...goal(3), opId: newId(), at: SERVER_NOW };
    const { state, ...info } = packOf();
    await db.execAsync(`
      INSERT INTO matches VALUES ('match', 'org', '${JSON.stringify(info)}', ${SERVER_NOW},
        '${JSON.stringify(state)}', 1, ${SERVER_NOW}, ${SERVER_NOW});
      INSERT INTO server_clock VALUES (1, 0, 0);
      INSERT INTO match_users VALUES ('u1', 'match');
      INSERT INTO ops (op_id, user_id, org_id, fixture_id, op)
        VALUES ('${op.opId}', 'u1', 'org', 'match', '${JSON.stringify(op)}');
      INSERT INTO problems VALUES (9, 'bad', 'u1', 'org', 'match', '${JSON.stringify(op)}', 'x', 1);
      PRAGMA user_version = 1;`);
    // Something goes wrong the first time.
    db.failOn('user_version = 2');
    await expect(openStore(db, { newId })).rejects.toThrow(/full/);
    const store = await openStore(db, { newId });
    expect(await db.getFirstAsync('PRAGMA user_version', [])).toEqual({ user_version: 2 });
    expect(await store.pending('match', 'u1')).toEqual([op]);
    expect(await store.problems('match')).toHaveLength(1);
    expect(await store.packs('u1')).toEqual([{ ...packOf(), orgId: 'org', serverAheadMs: 0 }]);
    await store.setSides('u1', 'match', ['home']);
    expect(await store.sides('u1', 'match')).toEqual(['home']);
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
      project(
        football,
        (await store.pack('match', 'u1')) as StoredPack,
        await store.pending('match'),
      ).score;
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
    expect((await store.pack('match', 'u1'))?.state.revision).toBe(1);
  });

  it('never puts an older state over a newer one, and takes the later of two equal ones', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match', { revision: 5 }), time.quick());
    const op = await store.add('u1', 'match', goal());
    const held = (name: string) => ({ deviceId: 'phone', name });
    const at = (seconds: number) => iso(SERVER_NOW + seconds * 1_000);
    const holder = async () => (await store.pack('match', 'u1'))?.state.clockPhone?.name;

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

describe('settle: what another phone has', () => {
  it('keeps taken and forbidden actions, and drops a taken clock and finish', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf(), time.quick());
    const ops = await store.addAll('u1', 'match', [
      goal(),
      clock(),
      { kind: 'void', eventId: 'event-1' },
      { kind: 'finish' },
      { kind: 'lineup', teamId: 'away', entries: [] },
    ]);
    const results = ops.map(({ opId, kind }) =>
      kind === 'lineup'
        ? { opId, outcome: 'forbidden' as const, part: 'away' as const, error: 'x' }
        : // The kind decides, whatever part the answer names.
          { opId, outcome: 'taken' as const, part: 'home' as const, holderName: 'Farai' },
    );
    await store.settle('match', results, stateOf({ revision: 2 }), time.quick());
    expect((await store.pending('match')).map((o) => o.kind)).toEqual(['event', 'void', 'lineup']);
    expect(await store.problems('match')).toEqual([]);
    expect((await store.pack('match', 'u1'))?.state.revision).toBe(2);
  });
});

describe('sides and the own clock', () => {
  const local = { period: 1, running: true, periodEnded: false, elapsedMs: 0, anchorAt: 5 };

  it('keeps the chosen sides for each user and match, and the clock for the match', async () => {
    const { store, db, time } = await newStore();
    for (const id of ['match', 'other']) {
      await store.savePack('u1', 'org', packOf(id), time.quick());
    }
    expect(await store.sides('u1', 'match')).toBeNull();
    expect(await store.localClock('match')).toBeNull();
    await store.setSides('u1', 'match', ['away', 'home', 'away']);
    await store.setSides('u2', 'match', []);
    await store.setLocalClock('match', local);
    const again = await openStore(db, { newId });
    expect(await again.sides('u1', 'match')).toEqual(['home', 'away']);
    expect(await again.sides('u2', 'match')).toEqual([]);
    expect(await again.sides('u1', 'other')).toBeNull();
    expect(await again.localClock('match')).toEqual(local);
    expect(await again.localClock('other')).toBeNull();
    await again.setSides('u1', 'match', ['away']);
    expect(await again.sides('u1', 'match')).toEqual(['away']);
    await again.setLocalClock('match', null);
    expect(await again.localClock('match')).toBeNull();
  });

  it('go with the match, and only with it', async () => {
    const { store, db, time } = await newStore();
    for (const id of ['old', 'shared']) {
      await store.savePack('u1', 'org', packOf(id), time.quick());
      await store.setSides('u1', id, ['home']);
      await store.setLocalClock(id, local);
    }
    await store.savePack('u2', 'org', packOf('shared'), time.quick());
    time.at += 15 * DAY;
    await store.purge('u1', 14);
    expect(await store.sides('u1', 'old')).toBeNull();
    expect(await store.localClock('old')).toBeNull();
    // Another user of the phone still has this one.
    expect(await store.localClock('shared')).toEqual(local);
    await store.purge(null, 14);
    expect(await db.getAllAsync('SELECT * FROM match_sides', [])).toEqual([]);
    expect(await db.getAllAsync('SELECT * FROM local_clock', [])).toEqual([]);
  });
});

describe('discardSide', () => {
  it("deletes a user's waiting actions and lineups of one side, with all that is about them", async () => {
    const { store, db, time } = await newStore();
    const sent = eventOf(1, { teamId: 'away' });
    const pack = packOf('match', { events: [sent] });
    await store.savePack('u1', 'org', pack, time.quick());
    await store.savePack('u1', 'org', packOf('other'), time.quick());
    const away = (fields: object = {}) => goal(1, { teamId: 'away', ...fields });
    const home = await store.add('u1', 'match', goal());
    const first = await store.add('u1', 'match', away());
    const replaces = { eventOpId: first.opId };
    const [, moved] = await store.addAll('u1', 'match', [
      { kind: 'void', ...replaces },
      // It becomes a goal of the other team, and what is about that goes too.
      goal(2, { replaces }),
    ]);
    await store.addAll('u1', 'match', [
      { kind: 'void', eventOpId: moved?.opId },
      { kind: 'void', eventId: sent.id },
      { kind: 'lineup', teamId: 'away', entries: [] },
    ]);
    const kept = await store.addAll('u1', 'match', [
      clock(),
      { kind: 'void', eventOpId: home.opId },
      { kind: 'lineup', teamId: 'home', entries: [] },
    ]);
    const theirs = await store.add('u2', 'match', away());
    await store.add('u1', 'other', away());

    db.failOn('DELETE FROM ops');
    await expect(store.discardSide('u1', 'match', 'away')).rejects.toThrow(/full/);
    expect(await store.pending('match', 'u1')).toHaveLength(10);
    await store.discardSide('u1', 'match', 'away');
    expect(await store.pending('match', 'u1')).toEqual([home, ...kept]);
    expect(await store.pending('match', 'u2')).toEqual([theirs]);
    expect(await store.pending('other')).toHaveLength(1);
  });
});

describe('discardSignOffs', () => {
  it('deletes the names that a user typed in one match, and nothing else', async () => {
    const { store, db, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match'), time.quick());
    await store.savePack('u1', 'org', packOf('other'), time.quick());
    const signer = { role: 'REFEREE', name: 'R Moyo' } as const;
    const typed = { kind: 'signOff', ...signer, homeScore: 0, awayScore: 0 } as const;
    const kept = await store.addAll('u1', 'match', [goal(), { kind: 'finish' }]);
    await store.addAll('u1', 'match', [typed, typed]);
    const theirs = await store.add('u2', 'match', typed);
    const other = await store.add('u1', 'other', typed);
    db.failOn('DELETE FROM ops');
    await expect(store.discardSignOffs('u1', 'match')).rejects.toThrow(/full/);
    await store.discardSignOffs('u1', 'match');
    expect(await store.pending('match')).toEqual([...kept, theirs]);
    expect(await store.pending('other')).toEqual([other]);
  });
});

describe('discardMatch', () => {
  it('deletes all that a user has waiting for one match, and nothing else', async () => {
    const { store, db, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match'), time.quick());
    await store.savePack('u1', 'org', packOf('other'), time.quick());
    await store.addAll('u1', 'match', [clock(), goal(), { kind: 'finish' }]);
    const theirs = await store.add('u2', 'match', goal());
    const other = await store.add('u1', 'other', goal());
    db.failOn('DELETE FROM ops');
    await expect(store.discardMatch('u1', 'match')).rejects.toThrow(/full/);
    await store.discardMatch('u1', 'match');
    expect(await store.pending('match')).toEqual([theirs]);
    expect(await store.pending('other')).toEqual([other]);
  });
});

describe('packs', () => {
  it('what a user may record and whom they may pick is their own, whoever saved the match last', async () => {
    const { store, time } = await newStore();
    const of = (side: SideKey, revision: number, ms = 0) => {
      const pack = packOf('match', { revision, serverNow: iso(SERVER_NOW + ms) });
      pack.squads[side] = [{ playerId: side, name: side, shirtNumber: 1, position: null }];
      return { ...pack, mySides: [side], teamSides: [side] };
    };
    await store.savePack('u1', 'org', of('home', 1), time.quick());
    await store.savePack('u2', 'org', of('away', 2, 1), time.quick());
    const [one, two] = [await store.pack('match', 'u1'), await store.pack('match', 'u2')];
    expect(one).toMatchObject({ mySides: ['home'], teamSides: ['home'], state: { revision: 2 } });
    expect(two).toMatchObject({ mySides: ['away'], teamSides: ['away'], state: { revision: 2 } });
    expect([one?.squads.home, one?.squads.away].map((s) => s?.length)).toEqual([1, 0]);
    expect([two?.squads.home, two?.squads.away].map((s) => s?.length)).toEqual([0, 1]);
    expect(await store.packs('u1')).toEqual([one]);
    // An answer that arrives late does not bring old rights back.
    await store.savePack('u1', 'org', { ...of('away', 3, 5) }, time.quick());
    await store.savePack('u1', 'org', of('home', 1), time.quick());
    expect(await store.pack('match', 'u1')).toMatchObject({ mySides: ['away'] });
    // Of somebody whose rights the phone never heard, the server decides.
    expect(await store.pack('match', 'u3')).toMatchObject({
      mySides: ['home', 'away'],
      teamSides: [],
      everyTeam: true,
      squads: { home: [], away: [] },
    });
  });

  it('what a user may do is theirs, the officials and the organisation are the match’s', async () => {
    const { store, time } = await newStore();
    const officials = [{ role: 'REFEREE', name: 'T Moyo' } as const];
    const one = { ...packOf(), everyTeam: false, byCode: true };
    await store.savePack('u1', 'org', one, time.quick());
    await store.savePack(
      'u2',
      'org',
      { ...packOf('match', { revision: 2 }), officials },
      time.quick(),
    );
    expect(await store.pack('match', 'u1')).toMatchObject({
      ...{ everyTeam: false, byCode: true, orgName: 'Harare League' },
    });
    expect(await store.pack('match', 'u2')).toMatchObject({
      ...{ everyTeam: true, byCode: false, officials },
    });
  });

  it('a match that an earlier version of the app saved can still be shown and scored', async () => {
    const db = openDb();
    await db.execAsync(VERSION_1);
    // As an API gave it that knew one phone for a match.
    const { state, mySides, teamSides, everyTeam, byCode, orgName, officials, ...info } = packOf();
    expect(orgName).not.toBe('');
    const { seats, clockPhone, twoTeam, refereeMustSign, ...old } = state;
    await db.execAsync(`
      INSERT INTO matches VALUES ('match', 'org', '${JSON.stringify(info)}', ${SERVER_NOW},
        '${JSON.stringify(old)}', 1, ${SERVER_NOW}, ${SERVER_NOW});
      INSERT INTO server_clock VALUES (1, 0, 0);
      INSERT INTO match_users VALUES ('u1', 'match');
      PRAGMA user_version = 1;`);
    const store = await openStore(db, { newId, now: () => SERVER_NOW });
    expect(await store.pack('match', 'u1')).toEqual({
      ...info,
      mySides,
      teamSides,
      everyTeam,
      byCode,
      orgName: '',
      officials,
      state: { ...old, seats, clockPhone, twoTeam, refereeMustSign },
      orgId: 'org',
      serverAheadMs: 0,
    });
  });

  it('saving a pack keeps pending operations and a newer state', async () => {
    const { store, time } = await newStore();
    await store.savePack('u1', 'org', packOf('match', { revision: 3 }), time.quick());
    const op = await store.add('u1', 'match', goal());
    await store.savePack('u1', 'org', packOf('match', { revision: 2, period: 0 }), time.quick());
    expect((await store.pack('match', 'u1'))?.state).toMatchObject({ revision: 3, period: 1 });
    await store.savePack('u1', 'org', packOf('match', { revision: 4, period: 2 }), time.quick());
    expect((await store.pack('match', 'u1'))?.state).toMatchObject({ revision: 4, period: 2 });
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
    const pack = await store.pack('match', 'u1');
    expect(pack?.squads.home).toEqual([player]);
    expect(pack?.state.revision).toBe(7);
    // But an older one does not take them away.
    await store.savePack('u1', 'org', packOf(), time.quick());
    expect((await store.pack('match', 'u1'))?.squads.home).toEqual([player]);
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
    expect(await store.pack('nothing', 'u1')).toBeNull();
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
      const pack = (await store.pack('match', 'u1')) as StoredPack;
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
    expect((await again.pack('match', 'u1'))?.serverAheadMs).toBe(-HOUR);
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
    expect(await store.pack('done', 'u1')).toBeNull();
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
    expect(await store.pack('one', 'u1')).toBeNull();
    expect(await store.pack('two', 'u2')).toBeNull();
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
    expect(await store.pack('match', 'u1')).not.toBeNull();
  });
});
