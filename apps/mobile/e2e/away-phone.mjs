// A second phone at the match, without a screen: the store, the projection and the sending of the
// app itself (`@ss/scoring`) against the real API, signed in with an account of its own. In the
// flow `two-teams` it is the away team's phone; in the dry run another one plays the home side.
//
// It repeats small parts of the app, so a fault in the app's own code for these does not show here:
// - `memoryDb`: how the app opens its database (expo-sqlite, `src/boot.ts`);
// - `follow` and `until`: when the app asks for news, and what it then does with it (`openMatch.ts`);
// - `startAlone`: `goAlone` in `src/scoring/parts.ts`, and `clock`: the buttons of `ClockBar.tsx`;
// - `sign` and `refereeSign`: what the page "Check and sign" asks, allows and sends.
// The app's unit tests and the flow itself are for these.
import { SPORTS } from '@ss/sports';
import { clockAt, openStore, project, syncMatch } from '@ss/scoring';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

const FOLLOW_MS = 1000;

/** What the store uses of expo-sqlite, over Node's own SQLite. In memory: it ends with the phone. */
function memoryDb() {
  const db = new DatabaseSync(':memory:');
  const self = {
    execAsync: async (source) => db.exec(source),
    runAsync: async (source, params) => db.prepare(source).run(...params),
    getFirstAsync: async (source, params) => db.prepare(source).get(...params) ?? null,
    getAllAsync: async (source, params) => db.prepare(source).all(...params),
    async withTransactionAsync(task) {
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close: () => db.close(),
  };
  return self;
}

/** `api`: signed in as somebody who is linked to the team of `side`. */
export async function openPhone({ api, orgId, fixtureId, side }) {
  const { id: userId } = await api.auth.me();
  const db = memoryDb();
  const store = await openStore(db, { now: Date.now, newId: randomUUID });
  const deviceId = randomUUID();
  let online = true;

  /** Asks the server, with the times that the store learns the server's clock from. */
  async function ask(request) {
    assert.ok(online, 'this phone has no signal');
    const sentAt = Date.now();
    const answer = await request();
    return { answer, times: { sentAt, receivedAt: Date.now() } };
  }

  async function load() {
    const { answer, times } = await ask(() => api.scoring.pack(orgId, fixtureId));
    await store.savePack(userId, orgId, answer, times);
  }

  /** The match as this phone shows it. */
  async function look() {
    // The operations before the pack: see `ScoringStore.pending`.
    const pending = await store.pending(fixtureId);
    const pack = await store.pack(fixtureId, userId);
    const def = SPORTS.get(pack.fixture.sport);
    const match = project(def, pack, pending, await store.problems(fixtureId), {
      deviceId,
      sides: await store.sides(userId, fixtureId),
      localClock: await store.localClock(fixtureId),
      own: pending,
    });
    return { def, pack, match, pending };
  }

  /** Sends what waits, and gets what is free of `join`. Fails unless the server took it all. */
  async function send(join = []) {
    assert.ok(online, 'this phone has no signal');
    const outcome = await syncMatch({
      ...{ store, api, deviceId, fixtureId, userId, join },
      now: Date.now,
    });
    const refused = (await store.problems(fixtureId)).map(
      ({ op, error }) => `${op.kind}: ${error}`,
    );
    assert.deepEqual({ outcome, refused }, { outcome: 'synced', refused: [] });
  }

  /** Saves what its user does, as the app does, and sends it when there is a signal. */
  async function act(...ops) {
    const added = await store.addAll(userId, fixtureId, ops);
    if (online) await send();
    return added;
  }

  async function follow() {
    const { pack } = await look();
    const { answer, times } = await ask(() =>
      api.scoring.state(orgId, fixtureId, pack.state.revision),
    );
    // Null: nothing has changed since that revision.
    if (answer.state) await store.settle(fixtureId, [], answer.state, times);
  }

  /** What the match looks like here, on a line, for a step that fails. */
  async function describe() {
    const { match, pending } = await look();
    const { score, clock, status, record, done, flags, signOffs, timeline, seats } = match;
    return [
      `${online ? 'online' : 'offline'}, ${pending.length} to send`,
      `${status}, period ${clock.period}${clock.periodEnded ? ' ended' : ''}`,
      `${score.home}-${score.away}, ${record.verification ?? 'no result'}`,
      `recorded by: ${seats.map((s) => `${s.side} (${s.kind})`).join(' and ') || 'nobody'}`,
      `entries: ${timeline.map((e) => `${e.side} ${e.type} ${e.minute}'`).join(', ') || 'none'}`,
      `flags: ${flags.map((f) => f.outcome).join(', ') || 'none'}`,
      `entered everything: ${done.join(' and ') || 'nobody'}`,
      `signed: ${signOffs.map((s) => s.role).join(', ') || 'nobody'}`,
    ].join('; ');
  }

  /** Follows the match until it is so; `what` says what is waited for. */
  async function until(what, test, ms = 30_000) {
    const end = Date.now() + ms;
    for (;;) {
      const seen = await look();
      if (test(seen.match, seen)) return seen;
      if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
      await sleep(FOLLOW_MS);
      await follow();
    }
  }

  await load();
  return {
    load,
    look,
    act,
    until,
    describe,
    /** The way of the app: chooses the side, and gets it. */
    async join() {
      await store.setSides(userId, fixtureId, [side]);
      await send([side]);
    },
    /** Without a signal nothing is sent and nothing is heard, until it is back. */
    loseSignal: () => (online = false),
    async findSignal() {
      online = true;
      await send();
      await load();
    },
    /** The next period begins on this phone alone, as nobody told it of the match's own clock. */
    async startAlone() {
      const { match } = await look();
      await store.setLocalClock(fixtureId, {
        ...{ period: match.clock.period + 1, running: true, periodEnded: false, elapsedMs: 0 },
        anchorAt: Date.now(),
      });
    },
    /** Something that a player did just now, at the time that this phone shows. */
    async log(type, playerId) {
      const { def, match, pack } = await look();
      const at = Date.now();
      const { period, clockMs } = clockAt(def, match.clock, at);
      const teamId = pack.fixture[side].id;
      const [op] = await act({ kind: 'event', type, teamId, playerId, period, clockMs, at });
      return op.opId;
    },
    /** `to`: 'start' the next period, or 'end' the one that is played. */
    async clock(to) {
      const { def, match } = await look();
      const at = Date.now();
      const { period } = match.clock;
      const { elapsedMs } = clockAt(def, match.clock, at);
      await act(
        to === 'start'
          ? {
              kind: 'clock',
              period: period + 1,
              running: true,
              periodEnded: false,
              elapsedMs: 0,
              at,
            }
          : { kind: 'clock', period, running: false, periodEnded: true, elapsedMs, at },
      );
    },
    /** As the team of this phone, with its account. */
    async sign() {
      const { match } = await look();
      const signed = await ask(() =>
        api.scoring.sign(orgId, fixtureId, { side, recordHash: match.record.hash }),
      );
      await store.settle(fixtureId, [], signed.answer, signed.times);
    },
    async refereeSign(name) {
      const { match } = await look();
      const signed = await ask(() =>
        api.scoring.refereeSign(orgId, fixtureId, { name, recordHash: match.record.hash }),
      );
      await store.settle(fixtureId, [], signed.answer, signed.times);
    },
    close: () => db.close(),
  };
}
