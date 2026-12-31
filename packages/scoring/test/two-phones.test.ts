import type { EventRef, MatchPart, ScoringOp, SideKey } from '@ss/sdk';
import { football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import { project, syncMatch, type LocalMatch, type StoredPack } from '../src';
import { clock, goal, newStore, packOf, phoneClock, SERVER_NOW } from './fixtures';
import { EVENT_REMOVED, FakeServer } from './server';

/** Random numbers that are the same in every run (mulberry32). */
function randomOf(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T,
    upTo: (n: number) => Math.floor(next() * n),
  };
}
type Random = ReturnType<typeof randomOf>;

const SIDES = ['home', 'away'] as const;
const PARTS = ['home', 'away', 'clock'] as const;
const comparable = (m: LocalMatch) => ({
  score: m.score,
  timeline: m.timeline.map((e) => `${e.opId} ${e.side} ${e.period}/${e.clockMs}`).sort(),
});

/** One phone, its user, and what the test knows of what was done on it. */
async function phoneOf(server: FakeServer, userId: string, random: Random) {
  const { store, time } = await newStore(phoneClock(SERVER_NOW));
  const deviceId = `phone of ${userId}`;
  /** Goals that this phone logged, and those that it took back or changed. */
  const logged: ScoringOp[] = [];
  const undone = new Set<string>();
  const discarded = new Set<string>();

  const hear = () => {
    const pack = { ...packOf('match', server.state()), mySides: server.mySides(userId) };
    return store.savePack(userId, 'org', { ...pack, state: server.state() }, time.quick());
  };
  await hear();
  const show = async () => {
    const pending = await store.pending('match');
    const pack = (await store.pack('match')) as StoredPack;
    const sides = await store.sides(userId, 'match');
    return project(football, pack, pending, await store.problems('match'), {
      deviceId,
      sides,
      localClock: null,
    });
  };
  const sync = (take?: MatchPart[]) =>
    syncMatch({
      store,
      api: server.client(userId),
      deviceId,
      fixtureId: 'match',
      userId,
      now: time.now,
      ...(take ? { take } : {}),
    });

  /** One thing that a scorer may do. */
  async function act(sides: readonly SideKey[]): Promise<void> {
    if (random.chance(0.1)) {
      await store.add(userId, 'match', clock({ elapsedMs: random.upTo(60_000) }));
      return;
    }
    const { timeline } = await show();
    const wrong = random.chance(0.45)
      ? random.of(timeline.filter((e) => sides.includes(e.side)))
      : null;
    if (!wrong) {
      const op = await store.add(
        userId,
        'match',
        goal(random.upTo(45), { teamId: random.of(sides) }),
      );
      logged.push(op);
      return;
    }
    const ref =
      wrong.opId === null || (wrong.sent && random.chance(0.3))
        ? { eventId: wrong.eventId as string }
        : { eventOpId: wrong.opId };
    if (wrong.opId !== null) undone.add(wrong.opId);
    const again = random.chance(0.5)
      ? [goal(random.upTo(45), { teamId: wrong.side, replaces: ref })]
      : [];
    const [, corrected] = await store.addAll(userId, 'match', [{ kind: 'void', ...ref }, ...again]);
    if (corrected) logged.push(corrected);
  }
  return { userId, store, hear, show, sync, act, logged, undone, discarded };
}

/** Between two requests of the next run, the other user takes something, or a side comes free. */
function changeHands(server: FakeServer, other: string, random: Random): void {
  const part = random.of(PARTS);
  const free = random.chance(0.5);
  server.afterApply = async () => {
    server.afterApply = null;
    if (free && part !== 'clock') {
      server.seats.delete(part);
      server.revision += 1;
      return;
    }
    const request = { deviceId: `phone of ${other}`, take: [part], sentAt: SERVER_NOW, ops: [] };
    await server.client(other).scoring.sync('org', 'match', request);
  };
}

/** Makes the next request or its answer get lost, sometimes. */
function lose(server: FakeServer, random: Random): boolean {
  const how = random.of(['no', 'no', 'request', 'answer', 'second']);
  if (how === 'request') server.faults.push(() => new Error('down'));
  if (how === 'second') server.faults.push(null, () => new Error('down'));
  if (how === 'answer') {
    server.afterApply = () => {
      server.afterApply = null;
      throw new Error('socket hang up');
    };
  }
  return how !== 'no';
}

describe.each(['neutral', 'teams'] as const)('two phones and the server agree (%s)', (who) => {
  it.each(Array.from({ length: 25 }, (_, i) => i + 1))('seed %i', async (seed) => {
    const random = randomOf(seed);
    const server = new FakeServer();
    if (who === 'teams') {
      server.rights.set('A', { linked: ['home'] });
      server.rights.set('B', { linked: ['away'] });
    }
    const phones = [await phoneOf(server, 'A', random), await phoneOf(server, 'B', random)];

    /** Whose last answer may have been lost. */
    const unsure = new Set<string>();

    for (let step = 0; step < 60; step++) {
      const phone = random.of(phones);
      const { store, userId } = phone;
      const what = random.upTo(10);
      if (what < 6) {
        // Now and then a long time without a signal.
        const times = random.chance(0.06) ? 110 : 1 + random.upTo(5);
        const chosen = (await store.sides(userId, 'match')) ?? server.mySides(userId);
        for (let i = 0; i < times && chosen.length > 0; i++) await phone.act(chosen);
      } else if (what === 6 && who === 'teams') {
        await store.setSides(userId, 'match', random.of([['home'], ['away'], ['home', 'away']]));
      } else {
        const take = random.chance(0.4) ? [random.of(PARTS)] : undefined;
        if (!take && !unsure.has(userId) && random.chance(0.5)) {
          // Nothing changes meanwhile, so the phone knows what the server will make of it.
          await phone.hear();
          const expected = comparable(await phone.show());
          await phone.sync();
          expect(comparable(await phone.show()), `step ${step}`).toEqual(expected);
        } else {
          // A void may have arrived without its correction, and no state says whose void it was.
          if (lose(server, random)) unsure.add(userId);
          else {
            unsure.delete(userId);
            if (random.chance(0.4)) changeHands(server, userId === 'A' ? 'B' : 'A', random);
          }
          await phone.sync(take);
        }
        server.faults.length = 0;
        server.afterApply = null;
      }
    }

    // The match is over: each phone sends all that it has.
    for (const phone of phones) {
      const { userId, store } = phone;
      await phone.sync(server.mySides(userId));
      const left = await store.pending('match');
      if (who === 'neutral') expect(left).toEqual([]);
      for (const op of left) phone.discarded.add(op.opId);
      // The team records its side itself: the person deletes what is left for it.
      for (const side of SIDES) {
        if (left.length > 0) await store.discardSide(userId, 'match', side);
      }
      expect(await store.pending('match')).toEqual([]);
    }

    const timelines = [];
    for (const phone of phones) {
      await phone.hear();
      timelines.push(comparable(await phone.show()));
      const problems = await phone.store.problems('match');
      const removed = problems.filter((p) => p.error === EVENT_REMOVED).map((p) => p.opId);
      // The undo of a correction that has no effect has none either. No other one is refused.
      const other = problems.filter((p) => p.error !== EVENT_REMOVED);
      for (const { op } of other) expect(removed).toContain((op as EventRef).eventOpId);
    }
    const there = server.events.filter((e) => !e.voided);
    const goals = (side: SideKey) => there.filter((e) => e.teamId === side).length;
    expect(timelines[0]).toEqual(timelines[1]);
    expect(timelines[0]?.score).toEqual({ home: goals('home'), away: goals('away') });
    expect(timelines[0]?.timeline).toHaveLength(there.length);

    const counted = new Map(there.map((e) => [e.clientId as string, e]));
    expect(counted.size).toBe(there.length);
    const gaveUp = new Set(phones.flatMap((p) => [...p.discarded]));
    const undone = new Set(phones.flatMap((p) => [...p.undone]));
    for (const { logged } of phones) {
      for (const { opId } of logged) {
        if (gaveUp.has(opId)) expect(counted.has(opId)).toBe(false);
        // An undo that the person deleted, because the other team records that side, is none.
        else if (undone.has(opId)) {
          if (who === 'neutral') expect(counted.has(opId), `undone ${opId}`).toBe(false);
        } else if (server.answers.get(opId) !== EVENT_REMOVED) {
          expect(counted.has(opId), `lost ${opId}`).toBe(true);
        }
      }
    }
  });
});
