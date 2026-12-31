import type { EventRef, MatchPart, ScoringOp, SideKey } from '@ss/sdk';
import { football } from '@ss/sports';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  project,
  syncMatch,
  type LocalMatch,
  type NewOp,
  type ScoringStore,
  type StoredPack,
  type SyncOutcome,
} from '../src';
import { clock, flag, goal, missing, newStore, packOf, phoneClock, SERVER_NOW } from './fixtures';
import { EVENT_REMOVED, FakeServer } from './server';

vi.setConfig({ testTimeout: 30_000 });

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
const isFlagOp = (kind: string) => kind === 'flag' || kind === 'withdrawFlag';
const comparable = (m: LocalMatch) => ({
  score: m.score,
  timeline: m.timeline.map((e) => `${e.opId} ${e.side} ${e.period}/${e.clockMs}`).sort(),
  done: m.done,
  flags: m.flags.map((f) => `${f.opId} ${f.about?.opId} ${f.bySide} ${f.outcome}`).sort(),
});

/** The score that the entries make, by a count of its own. */
const entered = ({ events }: FakeServer) => {
  const goals = (side: SideKey) => events.filter((e) => !e.voided && e.teamId === side).length;
  return { home: goals('home'), away: goals('away') };
};
/** How often flags ended in which way, over all runs. */
const flagged = new Map<string, number>();
/** How often a match ended in a run that sent all that its phone had. */
const ends = { count: 0 };
/** How many flags were compared with what the server made of them. */
const compared = { count: 0 };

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
    const applied = server.applied.length;
    const queue = (await store.pending('match', userId)).map((op) => op.opId);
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
    // An end of the match comes after all that this phone logged before it, on every side.
    const order = server.applied.slice(applied).map((op) => op.opId);
    const arrived = queue.filter((opId) => order.includes(opId));
    const last = server.applied.at(-1);
    if (outcome === 'synced') {
      expect(order.filter((opId) => queue.includes(opId))).toEqual(arrived);
      if (order.length > 0 && last?.kind === 'finish') {
        ends.count += 1;
        expect(server.state().officialScore).toEqual(entered(server));
      }
    }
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

  /**
   * Whether the phone knows what becomes of the flags that wait here. Not when another user of it
   * waits too: whose entries go first decides who records what. Nor with more than one request,
   * as a side is covered only with the first that needs it. Nor when the server has answered
   * already: a flag that it refused, or added to another, is not in its state.
   */
  async function knowsFlags(): Promise<boolean> {
    const own = await store.pending('match', userId);
    const all = await store.pending('match');
    const flags = all.filter((op) => isFlagOp(op.kind));
    if (flags.length === 0) return true;
    const isAnswered = flags.some((op) => server.answers.has(op.opId));
    return all.length === own.length && own.length <= 100 && !isAnswered;
  }

  /** A flag of this side, or the end of one. */
  function disagree(
    side: SideKey,
    timeline: LocalMatch['timeline'],
    flags: LocalMatch['flags'],
  ): NewOp {
    const other = side === 'home' ? 'away' : 'home';
    const raised = random.of(flags.filter((f) => f.bySide === side));
    if (raised && random.chance(0.3)) return { kind: 'withdrawFlag', flagOpId: raised.opId };
    const asked = random.of(flags.filter((f) => f.bySide === other && f.flagId !== null));
    if (asked && random.chance(0.4)) {
      return goal(random.upTo(45), { teamId: side, answers: asked.flagId });
    }
    const wrong = random.of(timeline.filter((e) => e.side === other));
    if (!wrong || random.chance(0.4)) return missing({ side });
    return flag(
      wrong.eventId === null ? { eventOpId: wrong.opId as string } : { eventId: wrong.eventId },
      { side },
    );
  }

  /** One thing that a scorer may do. */
  async function act(sides: readonly SideKey[]): Promise<void> {
    const { timeline, status, flags } = await show();
    const own = new Set((await store.pending('match', userId)).map((op) => op.opId));
    // Nobody can take back what another user of the phone has not sent, nor disagree with it.
    const mayUndo = timeline.filter((e) => e.sent || own.has(e.opId as string));
    if (random.chance(0.2)) {
      const op = await store.add(userId, 'match', disagree(random.of(sides), mayUndo, flags));
      if (op.kind === 'event') logged.push(op);
      return;
    }
    if (random.chance(0.05)) {
      await store.add(userId, 'match', { kind: 'done', side: random.of(sides) });
      return;
    }
    // As in the app: a change of a finished match brings a new finish, and its clock is over.
    const end: NewOp[] = status === 'COMPLETED' ? [{ kind: 'finish' }] : [];
    if (random.chance(0.1)) {
      const next = random.chance(0.3)
        ? { kind: 'finish' as const }
        : clock({ elapsedMs: random.upTo(60_000) });
      await store.addAll(userId, 'match', end.length > 0 ? end : [next]);
      return;
    }
    const wrong = random.chance(0.45)
      ? random.of(mayUndo.filter((e) => sides.includes(e.side)))
      : null;
    if (!wrong) {
      const entry = goal(random.upTo(45), { teamId: random.of(sides) });
      const [op] = await store.addAll(userId, 'match', [entry, ...end]);
      logged.push(op as ScoringOp);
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
    const undo: NewOp = { kind: 'void', ...ref };
    const [, next] = await store.addAll(userId, 'match', [undo, ...again, ...end]);
    if (next?.kind === 'event') logged.push(next);
  }
  return {
    userId,
    deviceId,
    store,
    hear,
    show,
    sync,
    isTangled,
    knowsFlags,
    act,
    logged,
    undone,
    discarded,
  };
}

type Scorer = Awaited<ReturnType<typeof scorerOn>>;

/**
 * Between two requests of the next run, a side comes free, or `other` takes something, or one
 * after the other. It may be the same user on another phone. `logMore` makes a second request.
 */
function changeHands(
  server: FakeServer,
  { userId, deviceId }: Scorer,
  random: Random,
  logMore: () => Promise<void>,
): void {
  const part = random.of(PARTS);
  const how = random.of(['free', 'take', 'both']);
  server.afterApply = async () => {
    server.afterApply = null;
    if (how !== 'take' && part !== 'clock') {
      server.seats.delete(part);
      server.revision += 1;
    }
    if (how !== 'free' || part === 'clock') {
      const request = { deviceId, take: [part], sentAt: SERVER_NOW, ops: [] };
      await server.client(userId).scoring.sync('org', 'match', request);
    }
    await logMore();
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

// Or the checks of the official result and of the flags would prove nothing.
afterAll(() => {
  expect(ends.count).toBeGreaterThan(100);
  expect(compared.count).toBeGreaterThan(500);
  for (const how of ['open', 'corrected', 'withdrawn', 'upheld', 'dismissed']) {
    expect(flagged.get(how), how).toBeGreaterThan(10);
  }
});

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
        await scorerOn(server, await device('third'), 'A', random),
      ];
      // Often nobody comes for the other team, and only A can cover for it.
      if (who !== 'teams' || seed % 2 === 0) {
        phones.push(
          await scorerOn(server, await device('second'), 'B', random),
          await scorerOn(server, shared, 'C', random),
        );
      }

      for (let step = 0; step < 60; step++) {
        const phone = random.of(phones);
        const { store, userId } = phone;
        const what = random.upTo(10);
        const open = random.of(server.flags.filter((f) => f.outcome === 'open'));
        if (open && random.chance(0.1)) {
          server.decide(open, random.of(['upheld', 'dismissed'] as const));
        }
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
            const knowsFlags = await phone.knowsFlags();
            await phone.sync();
            const { flags, ...match } = comparable(await phone.show());
            const { flags: expectedFlags, ...expectedMatch } = expected;
            expect(match, `step ${step}`).toEqual(expectedMatch);
            if (knowsFlags) {
              compared.count += expectedFlags.length;
              expect(flags, `flags, step ${step}`).toEqual(expectedFlags);
            }
          } else {
            const isLost = lose(server, random);
            if (!isLost && random.chance(0.4)) {
              const others = phones.filter((p) => p.deviceId !== phone.deviceId);
              const chosen = (await store.sides(userId, 'match')) ?? server.mySides(userId);
              const logMore = async () => {
                if (random.chance(0.7)) await phone.act(chosen);
              };
              changeHands(server, random.of(others), random, logMore);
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
        // The undo of a correction that has no effect has none either. Of the others, only a
        // clock is refused that came after the end of the match.
        const other = problems.filter(
          (p) =>
            p.error !== EVENT_REMOVED &&
            p.error !== 'scoring.finished' &&
            p.op.kind !== 'done' &&
            !isFlagOp(p.op.kind),
        );
        for (const { op } of other) expect(removed).toContain((op as EventRef).eventOpId);
      }
      for (const { outcome, about, bySide } of server.flags) {
        flagged.set(outcome, (flagged.get(outcome) ?? 0) + 1);
        if (outcome !== 'open' || about === null) continue;
        const same = server.flags.filter((f) => f.about === about && f.bySide === bySide);
        expect(same.filter((f) => f.outcome === 'open')).toHaveLength(1);
        expect(server.events.find((e) => e.id === about)?.voided).toBe(false);
      }
      const there = server.events.filter((e) => !e.voided);
      for (const timeline of timelines) expect(timeline).toEqual(timelines[0]);
      expect(timelines[0]?.score).toEqual(entered(server));
      expect(timelines[0]?.timeline).toHaveLength(there.length);

      // Somebody ends the match, with all of it there.
      const [first] = phones as [Scorer];
      await first.store.add(first.userId, 'match', { kind: 'finish' });
      expect(await first.sync(['clock'])).toBe('synced');
      expect((await first.show()).official).toEqual(entered(server));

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
          } else if (server.answers.get(opId) !== EVENT_REMOVED && !server.overruled.has(opId)) {
            expect(counted.has(opId), `lost ${opId}`).toBe(true);
          }
        }
      }
    });
  },
);
