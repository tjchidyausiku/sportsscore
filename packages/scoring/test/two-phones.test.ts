import type { EventRef, MatchPart, ScoringOp, SideKey } from '@ss/sdk';
import { football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import {
  project,
  syncMatch,
  type LocalMatch,
  type ScoringStore,
  type StoredPack,
  type SyncOutcome,
} from '../src';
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

const time = phoneClock(SERVER_NOW);

/** One user on one phone, and what the test knows of what they did there. */
async function scorerOn(
  server: FakeServer,
  { store, deviceId }: { store: ScoringStore; deviceId: string },
  userId: string,
  random: Random,
) {
  /** Goals that this phone logged, and those that it took back or changed. */
  const logged: ScoringOp[] = [];
  const undone = new Set<string>();
  const discarded = new Set<string>();

  const hear = () => {
    const pack = {
      ...packOf('match', server.state()),
      mySides: server.mySides(userId),
      teamSides: server.teamSides(userId),
    };
    return store.savePack(userId, 'org', pack, time.quick());
  };
  await hear();
  const show = async () => {
    const pending = await store.pending('match');
    const pack = (await store.pack('match', userId)) as StoredPack;
    const sides = await store.sides(userId, 'match');
    return project(football, pack, pending, await store.problems('match'), {
      deviceId,
      sides,
      localClock: null,
      own: await store.pending('match', userId),
    });
  };
  const sync = async (take?: MatchPart[]): Promise<SyncOutcome> => {
    const before = server.moves.length;
    const outcome = await syncMatch({
      store,
      api: server.client(userId),
      deviceId,
      fixtureId: 'match',
      userId,
      now: time.now,
      ...(take ? { take } : {}),
    });
    // Nobody loses their side unasked, but to the team that they stood in for.
    const moves = server.moves.slice(before).filter((m) => m.deviceId === deviceId);
    for (const { from, to } of take ? [] : moves) expect([from, to]).toEqual(['covering', 'team']);
    return outcome;
  };

  /**
   * Whether another user of this phone waits with a change of the same event. The phone shows
   * both, in the order of logging, and the server hears only this one's first.
   */
  async function isTangled(): Promise<boolean> {
    const own = new Set((await store.pending('match', userId)).map((op) => op.opId));
    const changed: [Set<unknown>, Set<unknown>] = [new Set(), new Set()];
    for (const op of await store.pending('match')) {
      const ref = op.kind === 'void' ? op : op.kind === 'event' ? op.replaces : undefined;
      if (!ref) continue;
      const known = server.events.find((e) => e.id === ref.eventId);
      changed[own.has(op.opId) ? 0 : 1].add(known ? known.clientId : ref.eventOpId);
    }
    return [...changed[0]].some((id) => changed[1].has(id));
  }

  /** One thing that a scorer may do. */
  async function act(sides: readonly SideKey[]): Promise<void> {
    if (random.chance(0.1)) {
      await store.add(userId, 'match', clock({ elapsedMs: random.upTo(60_000) }));
      return;
    }
    const { timeline } = await show();
    const own = new Set((await store.pending('match', userId)).map((op) => op.opId));
    // Nobody can take back what another user of the phone has not sent.
    const mayUndo = timeline.filter((e) => e.sent || own.has(e.opId as string));
    const wrong = random.chance(0.45)
      ? random.of(mayUndo.filter((e) => sides.includes(e.side)))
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
  return { userId, deviceId, store, hear, show, sync, isTangled, act, logged, undone, discarded };
}

type Scorer = Awaited<ReturnType<typeof scorerOn>>;

/** Between two requests of the next run, somebody else takes something, or a side comes free. */
function changeHands(server: FakeServer, { userId, deviceId }: Scorer, random: Random): void {
  const part = random.of(PARTS);
  const free = random.chance(0.5);
  server.afterApply = async () => {
    server.afterApply = null;
    if (free && part !== 'clock') {
      server.seats.delete(part);
      server.revision += 1;
      return;
    }
    const request = { deviceId, take: [part], sentAt: SERVER_NOW, ops: [] };
    await server.client(userId).scoring.sync('org', 'match', request);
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

describe.each(['neutral', 'teams', 'mixed'] as const)(
  'the phones and the server agree (%s)',
  (who) => {
    it.each(Array.from({ length: 25 }, (_, i) => i + 1))('seed %i', async (seed) => {
      const random = randomOf(seed);
      const server = new FakeServer();
      if (who !== 'neutral') {
        server.rights.set('A', { linked: ['home'] });
        server.rights.set('B', { linked: ['away'] });
        // On the phone of A. The league's scorer in a mixed match.
        server.rights.set('C', who === 'mixed' ? { all: true } : { linked: ['away'] });
      }
      const device = async (deviceId: string) => ({
        deviceId,
        store: (await newStore(time)).store,
      });
      const shared = await device('first');
      const phones = [
        await scorerOn(server, shared, 'A', random),
        await scorerOn(server, await device('second'), 'B', random),
        await scorerOn(server, await device('third'), 'A', random),
        await scorerOn(server, shared, 'C', random),
      ];

      for (let step = 0; step < 90; step++) {
        const phone = random.of(phones);
        const { store, userId } = phone;
        const what = random.upTo(10);
        if (what < 6) {
          // Now and then a long time without a signal.
          const times = random.chance(0.06) ? 110 : 1 + random.upTo(5);
          const chosen = (await store.sides(userId, 'match')) ?? server.mySides(userId);
          for (let i = 0; i < times && chosen.length > 0; i++) await phone.act(chosen);
        } else if (what === 6 && who !== 'neutral') {
          await store.setSides(userId, 'match', random.of([['home'], ['away'], ['home', 'away']]));
        } else {
          const take = random.chance(0.4) ? [random.of(PARTS)] : undefined;
          if (!take && random.chance(0.5) && !(await phone.isTangled())) {
            // Nothing changes meanwhile, so the phone knows what the server will make of it.
            await phone.hear();
            const expected = comparable(await phone.show());
            await phone.sync();
            expect(comparable(await phone.show()), `step ${step}`).toEqual(expected);
          } else {
            const isLost = lose(server, random);
            if (!isLost && random.chance(0.4)) {
              const others = phones.filter(
                (p) => p.userId !== userId && p.deviceId !== phone.deviceId,
              );
              changeHands(server, random.of(others), random);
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
        const left = await store.pending('match', userId);
        if (who === 'neutral') expect(left).toEqual([]);
        for (const op of left) phone.discarded.add(op.opId);
        // The team records its side itself: the person deletes what is left for it.
        for (const side of SIDES) {
          if (left.length > 0) await store.discardSide(userId, 'match', side);
        }
        expect(await store.pending('match', userId)).toEqual([]);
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
      for (const timeline of timelines) expect(timeline).toEqual(timelines[0]);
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
  },
);
