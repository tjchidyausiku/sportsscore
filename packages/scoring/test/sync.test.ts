import {
  ApiError,
  type EventView,
  type ScoringPack,
  type SyncInput,
  type SyncResult,
} from '@ss/sdk';
import { football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import { project, syncMatch, type StoredPack, type SyncOutcome } from '../src';
import {
  clock,
  eventOf,
  goal,
  iso,
  MINUTE,
  newStore,
  packOf,
  SERVER_NOW,
  stateOf,
} from './fixtures';

type Answer = SyncInput & { orgId: string; fixtureId: string };

/** Answers each operation once and remembers it, as the API does. */
class FakeServer {
  readonly requests: Answer[] = [];
  readonly events: EventView[] = [];
  readonly answers = new Map<string, string | null>();
  /** What goes wrong with the next requests, in order; null lets one through. */
  readonly faults: ((() => unknown) | null)[] = [];
  /** Runs once a request has been applied, before its answer arrives. */
  afterApply: (() => Promise<void> | void) | null = null;
  /** Operations that make the whole batch malformed. */
  readonly malformed = new Set<string>();
  readonly rejects = new Map<string, string>();
  heldBy: string | null = null;
  typed = false;
  revision = 1;
  packs = 0;

  readonly scoring = {
    sync: async (orgId: string, fixtureId: string, input: SyncInput): Promise<SyncResult> => {
      this.requests.push({ orgId, fixtureId, ...input });
      const fault = this.faults.shift();
      if (fault) throw fault();
      if (input.ops.some((op) => this.malformed.has(op.opId))) {
        throw new ApiError(400, 'scoring.invalid', { path: 'ops.0' });
      }
      if (this.heldBy !== null && !input.takeOver) {
        throw new ApiError(409, 'scoring.takenOver', { holderName: this.heldBy });
      }
      this.heldBy = null;
      const results = input.ops.map((op): SyncResult['results'][number] => {
        const { opId } = op;
        const before = this.answers.get(opId);
        const error = before === undefined ? (this.rejects.get(opId) ?? null) : before;
        this.answers.set(opId, error);
        if (error !== null) return { opId, outcome: 'rejected', error };
        if (before === null) return { opId, outcome: 'duplicate' };
        this.revision += 1;
        if (op.kind === 'event') {
          this.events.push(eventOf(this.events.length + 1, { clientId: opId }));
        }
        return { opId, outcome: 'applied' };
      });
      const answer = { results, state: this.state() };
      await this.afterApply?.();
      return answer;
    },
    pack: async (): Promise<ScoringPack> => {
      this.packs += 1;
      return packOf('match', this.state(), {
        homeResult: { score: 5 },
        awayResult: { score: 4 },
        resultSource: 'MANUAL',
      });
    },
  };

  private state() {
    return stateOf({
      revision: this.revision,
      serverNow: iso(SERVER_NOW),
      events: [...this.events],
      homeScore: this.events.length,
      ...(this.typed ? { status: 'COMPLETED', resultSource: 'MANUAL' } : {}),
    });
  }
}

async function setUp() {
  const { store, time, db } = await newStore();
  await store.savePack('u1', 'org', packOf(), time.quick());
  const server = new FakeServer();
  const sync = (extra: { userId?: string; takeOver?: boolean } = {}): Promise<SyncOutcome> =>
    syncMatch({
      store,
      api: server,
      deviceId: 'phone',
      fixtureId: 'match',
      userId: 'u1',
      now: time.now,
      ...extra,
    });
  const score = async () => {
    const pending = await store.pending('match');
    return project(football, (await store.pack('match')) as StoredPack, pending).score;
  };
  const add = (minute = 1, userId = 'u1') => store.add(userId, 'match', goal(minute));
  return { store, time, db, server, sync, score, add };
}
const sentIds = (server: FakeServer) => server.requests.map((r) => r.ops.map((o) => o.opId));
const takeOvers = (server: FakeServer) => server.requests.map((r) => r.takeOver === true);

describe('syncMatch', () => {
  it('sends what waits, with the phone and its time, and settles it', async () => {
    const { store, server, sync, add, score, time } = await setUp();
    const op = await add();
    time.at += MINUTE;
    expect(await sync()).toBe('synced');
    expect(server.requests).toEqual([
      { orgId: 'org', fixtureId: 'match', deviceId: 'phone', sentAt: time.at, ops: [op] },
    ]);
    expect(await store.pending('match')).toEqual([]);
    expect(await score()).toEqual({ home: 1, away: 0 });
    // Nothing waits: no request.
    expect(await sync()).toBe('synced');
    expect(server.requests).toHaveLength(1);
  });

  it('an answer lost after the server applied it does not double a goal', async () => {
    const { store, server, sync, add, score } = await setUp();
    await add(1);
    await add(2);
    server.afterApply = () => {
      throw new Error('socket hang up');
    };
    expect(await sync()).toBe('offline');
    expect(await store.pending('match')).toHaveLength(2);
    expect(await score()).toEqual({ home: 2, away: 0 });
    server.afterApply = null;
    expect(await sync()).toBe('synced');
    expect(sentIds(server)[1]).toEqual(sentIds(server)[0]);
    expect(await store.pending('match')).toEqual([]);
    expect(server.events).toHaveLength(2);
    expect(await score()).toEqual({ home: 2, away: 0 });
  });

  it('operations added during a sync go out in the next batch, in order', async () => {
    const { store, server, sync, add } = await setUp();
    const first = await add(1);
    const later: string[] = [];
    server.afterApply = async () => {
      server.afterApply = null;
      later.push((await add(2)).opId, (await add(3)).opId);
    };
    expect(await sync()).toBe('synced');
    expect(sentIds(server)).toEqual([[first.opId], later]);
    expect(await store.pending('match')).toEqual([]);
  });

  it('sends at most 100 at a time, in order', async () => {
    const { server, sync, add } = await setUp();
    const ids: string[] = [];
    for (let i = 0; i < 230; i++) ids.push((await add(1)).opId);
    expect(await sync()).toBe('synced');
    expect(sentIds(server).map((b) => b.length)).toEqual([100, 100, 30]);
    expect(sentIds(server).flat()).toEqual(ids);
  });

  it.each<[string, () => unknown, SyncOutcome]>([
    ['401', () => new ApiError(401, 'auth.unauthorized'), 'signedOut'],
    ['403', () => new ApiError(403, 'orgs.forbidden'), 'forbidden'],
    ['404', () => new ApiError(404, 'orgs.notFound'), 'forbidden'],
    [
      '409',
      () => new ApiError(409, 'scoring.takenOver', { holderName: 'Other' }),
      { takenOverBy: 'Other' },
    ],
    ['409 without a name', () => new ApiError(409, 'scoring.takenOver'), { takenOverBy: '' }],
    ['429', () => new ApiError(429, 'errors.tooMany'), 'offline'],
    ['500', () => new ApiError(500, 'errors.unknown'), 'offline'],
    ['no network', () => new ApiError(0, 'errors.network'), 'offline'],
    ['a thrown TypeError', () => new TypeError('Network request failed'), 'offline'],
    ["a proxy's 400", () => new ApiError(400, 'errors.unknown'), 'offline'],
    ["a proxy's 400 with a text", () => new ApiError(400, 'errors.validation'), 'offline'],
    [
      '400 for the phone',
      () => new ApiError(400, 'scoring.invalid', { path: 'deviceId' }),
      'offline',
    ],
    ['400 for the time', () => new ApiError(400, 'scoring.invalid', { path: 'sentAt' }), 'offline'],
    [
      '400 for another reason',
      () => new ApiError(400, 'orgs.invalid', { path: 'ops.0' }),
      'offline',
    ],
    ['400 without a path', () => new ApiError(400, 'scoring.invalid'), 'offline'],
  ])('%s keeps every operation', async (_, fault, outcome) => {
    const { store, server, sync, add } = await setUp();
    const ops = [await add(1), await add(2)];
    server.faults.push(fault);
    expect(await sync()).toEqual(outcome);
    expect(server.requests).toHaveLength(1);
    expect(await store.pending('match')).toEqual(ops);
    expect(await store.problems('match')).toEqual([]);
    expect(await sync()).toBe('synced');
    expect(await store.pending('match')).toEqual([]);
  });

  it.each([
    ['a sign-in page of the network', undefined],
    ['an answer without the operations', { results: [], state: stateOf() }],
    ['an answer without a state', { results: [], state: null }],
  ])('%s is no answer: everything is kept, and it is not asked again at once', async (_, body) => {
    const { store, server, add, time } = await setUp();
    await add();
    let calls = 0;
    const api = {
      scoring: {
        ...server.scoring,
        sync: async () => {
          calls += 1;
          return body as unknown as SyncResult;
        },
      },
    };
    const input = { store, api, deviceId: 'phone', fixtureId: 'match', userId: 'u1' };
    expect(await syncMatch({ ...input, now: time.now })).toBe('offline');
    expect(calls).toBe(1);
    expect(await store.pending('match')).toHaveLength(1);
  });

  it('a rejection becomes a problem, also when the user may not score', async () => {
    const { store, server, sync, add } = await setUp();
    const op = await add();
    server.rejects.set(op.opId, 'orgs.forbidden');
    expect(await sync()).toBe('synced');
    expect(await store.pending('match')).toEqual([]);
    expect(await store.problems('match')).toMatchObject([
      { opId: op.opId, error: 'orgs.forbidden' },
    ]);
  });

  it('a failure to save the answer is an error, not "offline", and loses nothing', async () => {
    const { store, db, server, sync, add } = await setUp();
    await add();
    db.failOn('UPDATE matches SET state');
    await expect(sync()).rejects.toThrow(/full/);
    expect(await store.pending('match')).toHaveLength(1);
    expect(await sync()).toBe('synced');
    expect(server.events).toHaveLength(1);
  });

  describe('a malformed operation', () => {
    it('is found and becomes a problem, and the rest goes out in order', async () => {
      const { store, server, sync, add } = await setUp();
      const ops = [await add(1), await add(2), await add(3)];
      server.malformed.add(ops[1]?.opId as string);
      expect(await sync()).toBe('synced');
      expect(sentIds(server).map((b) => b.length)).toEqual([3, 1, 1, 1]);
      expect(server.events.map((e) => e.clientId)).toEqual([ops[0]?.opId, ops[2]?.opId]);
      expect(await store.problems('match')).toMatchObject([
        { opId: ops[1]?.opId, error: 'scoring.invalid' },
      ]);
    });

    it('does not keep the scorer from taking over', async () => {
      const { store, server, sync, add } = await setUp();
      await add(1);
      const bad = await add(2);
      server.malformed.add(bad.opId);
      server.heldBy = 'Other';
      expect(await sync({ takeOver: true })).toBe('synced');
      // The server reads a batch before it does anything, so the first one took nothing over.
      expect(takeOvers(server)).toEqual([true, true, false]);
      expect(await store.pending('match')).toEqual([]);
    });
  });

  describe('users', () => {
    it("one user's operations are never sent as another's", async () => {
      const { store, server, sync, add } = await setUp();
      const mine = await add(1, 'u1');
      const theirs = await add(2, 'u2');
      expect(await sync({ userId: 'u2' })).toBe('synced');
      expect(sentIds(server)).toEqual([[theirs.opId]]);
      expect(await store.pending('match')).toEqual([mine]);
      expect(await store.unsentCount('u1')).toBe(1);
      expect(await store.unsentCount('u2')).toBe(0);
    });

    it("another user's run waits for the first and sends its own", async () => {
      const { server, sync, add } = await setUp();
      const mine = await add(1, 'u1');
      const theirs = await add(2, 'u2');
      const runs = [sync(), sync({ userId: 'u2' }), sync({ userId: 'u2' })];
      expect(await Promise.all(runs)).toEqual(['synced', 'synced', 'synced']);
      expect(sentIds(server)).toEqual([[mine.opId], [theirs.opId]]);
    });
  });

  describe('one run at a time', () => {
    it('a second call returns the same promise', async () => {
      const { server, sync, add } = await setUp();
      await add();
      const first = sync();
      expect(sync()).toBe(first);
      await first;
      expect(server.requests).toHaveLength(1);
      expect(sync()).not.toBe(first);
    });

    it('whatever is added before a call has gone out when it resolves', async () => {
      // The call may come at any moment of a run, also just as it is about to end.
      for (let turns = 0; turns < 40; turns++) {
        const { store, sync, add } = await setUp();
        await add(1);
        const first = sync();
        for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
        await add(2);
        expect(await sync()).toBe('synced');
        expect(await store.pending('match'), `after ${turns} turns`).toEqual([]);
        await first;
      }
    });

    it('a run that failed does not block the next', async () => {
      const { server, sync, add } = await setUp();
      await add();
      server.faults.push(() => new Error('down'));
      expect(await sync()).toBe('offline');
      expect(await sync()).toBe('synced');
    });
  });

  describe('taking over', () => {
    it('is asked for once, with the first batch only', async () => {
      const { server, sync, add } = await setUp();
      server.heldBy = 'Other';
      for (let i = 0; i < 101; i++) await add();
      expect(await sync({ takeOver: true })).toBe('synced');
      expect(takeOvers(server)).toEqual([true, false]);
    });

    it('is never repeated after a failure: the next run says who has the match', async () => {
      const { store, server, sync, add } = await setUp();
      await add();
      server.heldBy = 'Other';
      server.faults.push(() => new Error('down'));
      expect(await sync({ takeOver: true })).toBe('offline');
      expect(await sync()).toEqual({ takenOverBy: 'Other' });
      expect(takeOvers(server)).toEqual([true, false]);
      expect(await store.pending('match')).toHaveLength(1);
    });

    it('asked for while a request is being refused, it still happens', async () => {
      const { server, sync, add } = await setUp();
      await add();
      server.heldBy = 'Other';
      let joined: Promise<SyncOutcome> | undefined;
      server.faults.push(() => {
        joined = sync({ takeOver: true });
        return new ApiError(409, 'scoring.takenOver', { holderName: 'Other' });
      });
      const background = sync();
      expect(await background).toBe('synced');
      expect(joined).toBe(background);
      expect(takeOvers(server)).toEqual([false, true]);
    });
  });

  it('fetches a result that an admin typed meanwhile, so that it can be shown', async () => {
    const { server, sync, add, store, score } = await setUp();
    await add();
    const finish = await store.add('u1', 'match', { kind: 'finish' });
    server.rejects.set(finish.opId, 'scoring.resultEntered');
    server.typed = true;
    expect(await sync()).toBe('synced');
    expect(server.packs).toBe(1);
    expect(await score()).toEqual({ home: 5, away: 4 });
  });

  it('fetches it once, at the end of the run', async () => {
    const { server, sync, add } = await setUp();
    for (let i = 0; i < 230; i++) await add();
    server.typed = true;
    const sentBefore: number[] = [];
    const { pack } = server.scoring;
    server.scoring.pack = () => {
      sentBefore.push(server.requests.length);
      return pack();
    };
    expect(await sync()).toBe('synced');
    expect(sentBefore).toEqual([3]);
  });

  it('what is added while it is fetched still goes out', async () => {
    const { store, server, sync, add } = await setUp();
    await add(1);
    server.typed = true;
    const { pack } = server.scoring;
    server.scoring.pack = async () => {
      await add(2);
      return pack();
    };
    expect(await sync()).toBe('synced');
    expect(await store.pending('match')).toEqual([]);
    expect(server.packs).toBe(1);
  });

  it("an answer that is handled late does not set the match's clock back", async () => {
    const { store, server, sync, time } = await setUp();
    await store.add('u1', 'match', clock());
    server.afterApply = () => {
      // The phone sleeps between the server's answer and its own next step.
      time.at += 20 * MINUTE;
    };
    await sync();
    expect((await store.pack('match'))?.serverAheadMs).toBe(0);
  });

  it('operations discarded during a sync stay discarded, and their answers are taken in', async () => {
    const { store, server, sync, add, score } = await setUp();
    await add(1);
    const bad = await add(2);
    server.rejects.set(bad.opId, 'results.playerRequired');
    server.afterApply = () => store.discardUnsent('u1');
    expect(await sync()).toBe('synced');
    expect(await store.pending('match')).toEqual([]);
    // What the server already took counts; what the scorer gave up on is no problem any more.
    expect(await score()).toEqual({ home: 1, away: 0 });
    expect(await store.problems('match')).toEqual([]);
    expect(server.requests).toHaveLength(1);
  });

  it('a match of only clock changes keeps them until they are answered', async () => {
    const { store, server, sync } = await setUp();
    const op = await store.add('u1', 'match', clock());
    server.faults.push(() => new Error('down'));
    await sync();
    expect(await store.pending('match')).toEqual([op]);
  });
});
