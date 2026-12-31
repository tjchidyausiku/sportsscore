import { ApiError, type MatchPart, type ScoringOp, type SideKey, type SyncResult } from '@ss/sdk';
import { football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import { project, syncMatch, type NewOp, type StoredPack, type SyncOutcome } from '../src';
import { clock, goal, MINUTE, newStore, packOf, SERVER_NOW, stateOf } from './fixtures';
import { FakeServer } from './server';

async function setUp() {
  const { store, time, db } = await newStore();
  await store.savePack('u1', 'org', packOf(), time.quick());
  const server = new FakeServer();
  const sync = (
    extra: { userId?: string; take?: MatchPart[]; join?: SideKey[] } = {},
  ): Promise<SyncOutcome> =>
    syncMatch({
      store,
      api: extra.userId === undefined ? server : server.client(extra.userId),
      deviceId: 'phone',
      fixtureId: 'match',
      userId: 'u1',
      now: time.now,
      ...extra,
    });
  const score = async () => {
    const pending = await store.pending('match');
    return project(football, (await store.pack('match', 'u1')) as StoredPack, pending).score;
  };
  const add = (minute = 1, userId = 'u1') => store.add(userId, 'match', goal(minute));
  return { store, time, db, server, sync, score, add };
}
const NOW = { sentAt: SERVER_NOW, receivedAt: SERVER_NOW };
const sentIds = (server: FakeServer) => server.requests.map((r) => r.ops.map((o) => o.opId));
const takes = (server: FakeServer) => server.requests.map((r) => r.take);
const covers = (server: FakeServer) => server.requests.map((r) => r.cover);

describe('syncMatch', () => {
  it('sends what waits, with the phone and its time, and settles it', async () => {
    const { store, server, sync, add, score, time } = await setUp();
    const op = await add();
    time.at += MINUTE;
    expect(await sync()).toBe('synced');
    expect(server.requests).toEqual([
      {
        orgId: 'org',
        fixtureId: 'match',
        userId: 'u1',
        deviceId: 'phone',
        sentAt: time.at,
        ops: [op],
      },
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
    ['409', () => new ApiError(409, 'errors.unknown'), 'offline'],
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

    it('does not keep the scorer from taking a side', async () => {
      const { store, server, sync, add } = await setUp();
      await add(1);
      const bad = await add(2);
      server.malformed.add(bad.opId);
      server.give('Other', 'home');
      expect(await sync({ take: ['home'] })).toBe('synced');
      // The server reads a batch before it does anything, so the first one took nothing.
      expect(takes(server)).toEqual([['home'], ['home'], undefined]);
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

  describe('parts that another phone has', () => {
    const lineup = (teamId: SideKey): NewOp => ({ kind: 'lineup', teamId, entries: [] });
    const away = (minute = 1, fields: object = {}) => goal(minute, { teamId: 'away', ...fields });

    it.each(['taken', 'forbidden'] as const)(
      'a side that is %s does not stop the other side or the lineups',
      async (outcome) => {
        const { store, server, sync } = await setUp();
        if (outcome === 'taken') server.give('Other', 'home');
        else server.rights.set('u1', { linked: ['away'] });
        const [home, one, sheet, own, two] = (await store.addAll('u1', 'match', [
          goal(1),
          away(2),
          lineup('home'),
          lineup('away'),
          away(3),
        ])) as [ScoringOp, ScoringOp, ScoringOp, ScoringOp, ScoringOp];
        const none = { taken: [], forbidden: [] };
        expect(await sync()).toEqual({ ...none, [outcome]: ['home'] });
        // Whoever may not act for a team sets no lineup for it either.
        const left = outcome === 'taken' ? [home] : [home, sheet];
        expect(server.applied).toEqual(
          [one, sheet, own, two].filter((op) => !left.some((l) => l.opId === op.opId)),
        );
        expect(await store.pending('match')).toEqual(left);
        expect(await store.problems('match')).toEqual([]);
      },
    );

    it('a run always ends: 231 waiting, some taken, some held', async () => {
      const { store, server, sync } = await setUp();
      server.give('Other', 'home');
      server.status = 'ABANDONED';
      const ops: ScoringOp[] = [];
      for (let i = 0; i < 231; i++) {
        const next = [goal(1), away(1), clock({ elapsedMs: i })][i % 3] as ReturnType<typeof goal>;
        ops.push(await store.add('u1', 'match', next));
      }
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(server.applied).toHaveLength(77);
      expect(await store.pending('match')).toEqual(ops.filter((_, i) => i % 3 !== 1));
      // What was set aside is not asked about again in the same run.
      expect(server.requests.map((r) => r.ops.length)).toEqual([100, 44]);
    });

    it('what is set aside stays so when its side comes free during the run', async () => {
      const { store, server, sync } = await setUp();
      server.give('Other', 'home');
      const first = await store.add('u1', 'match', goal(1));
      for (let i = 0; i < 99; i++) await store.add('u1', 'match', away());
      const later = await store.add('u1', 'match', goal(2));
      server.afterApply = () => void server.seats.delete('home');
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(await store.pending('match')).toEqual([first, later]);
      // The next run begins with the oldest again.
      expect(await sync()).toBe('synced');
      expect(server.applied.slice(-2)).toEqual([first, later]);
    });

    it('taken clock operations are dropped, taken actions are kept', async () => {
      const { store, server, sync, add } = await setUp();
      server.give('Other', 'home', 'clock');
      await store.add('u1', 'match', clock());
      const kept = await add();
      await store.add('u1', 'match', { kind: 'finish' });
      expect(await sync()).toEqual({ taken: ['home', 'clock'], forbidden: [] });
      expect(await store.pending('match')).toEqual([kept]);
      expect(await store.problems('match')).toEqual([]);
    });

    it('says that another phone runs the clock, also when nothing waits any more', async () => {
      const { store, server, sync } = await setUp();
      server.give('Other', 'clock');
      await store.add('u1', 'match', clock());
      expect(await sync()).toEqual({ taken: ['clock'], forbidden: [] });
      expect(await store.unsentCount('u1')).toBe(0);
      expect(await sync()).toBe('synced');
    });

    it('comes before what an admin holds', async () => {
      const { store, server, sync, add } = await setUp();
      server.give('Other', 'home');
      server.status = 'ABANDONED';
      await add();
      await store.add('u1', 'match', { kind: 'finish' });
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
    });

    it('a correction that concerns two sides waits for either', async () => {
      const { store, server, sync, add } = await setUp();
      const wrong = await add();
      await sync();
      server.give('Other', 'home');
      const ref = { eventOpId: wrong.opId };
      const ops = await store.addAll('u1', 'match', [
        { kind: 'void', ...ref },
        away(1, { replaces: ref }),
      ]);
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(await store.pending('match')).toEqual(ops);
      expect(await sync({ take: ['home'] })).toBe('synced');
      expect(server.events.filter((e) => !e.voided).map((e) => e.teamId)).toEqual(['away']);
    });
  });

  describe('what is about something that still waits', () => {
    it('an undo of a goal that was taken waits with it, also beyond 100 operations', async () => {
      const { store, server, sync, add } = await setUp();
      server.give('Other', 'home');
      const wrong = await add();
      const again = goal(1, { teamId: 'away' });
      for (let i = 0; i < 120; i++) await store.add('u1', 'match', again);
      const ref = { eventOpId: wrong.opId };
      const undo = await store.add('u1', 'match', { kind: 'void', ...ref });
      server.afterApply = () => void server.seats.delete('home');
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(await store.pending('match')).toEqual([wrong, undo]);
      expect(await sync()).toBe('synced');
      expect(await store.problems('match')).toEqual([]);
      expect(server.state()).toMatchObject({ homeScore: 0, awayScore: 120 });
    });

    it('a chain of corrections in a row waits as a whole', async () => {
      const { store, server, sync, add } = await setUp();
      server.give('Other', 'home');
      let last = await add();
      const ops = [last];
      for (let i = 0; i < 60; i++) {
        const replaces = { eventOpId: last.opId };
        const pair = await store.addAll('u1', 'match', [
          { kind: 'void', ...replaces },
          goal(2 + i, { replaces }),
        ]);
        ops.push(...pair);
        last = pair[1] as ScoringOp;
      }
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(server.requests).toHaveLength(1);
      expect(await store.pending('match')).toEqual(ops);
      expect(await sync({ take: ['home'] })).toBe('synced');
      expect(server.state().homeScore).toBe(1);
      expect(await store.problems('match')).toEqual([]);
    });

    it('is not sent while another user of the phone has that unsent', async () => {
      const { store, server, sync, add } = await setUp();
      const theirs = await add(1, 'u2');
      const undo = await store.add('u1', 'match', { kind: 'void', eventOpId: theirs.opId });
      const own = await add(2);
      expect(await sync()).toBe('held');
      expect(server.applied).toEqual([own]);
      expect(await store.pending('match', 'u1')).toEqual([undo]);
      expect(await sync({ userId: 'u2' })).toBe('synced');
      expect(await sync()).toBe('synced');
      expect(server.state().homeScore).toBe(1);
    });

    it('is not sent before it when a malformed batch goes one by one', async () => {
      const { store, server, sync, add } = await setUp();
      server.give('Other', 'home');
      const wrong = await add();
      const undo = await store.add('u1', 'match', { kind: 'void', eventOpId: wrong.opId });
      const bad = await store.add('u1', 'match', goal(1, { teamId: 'away' }));
      server.malformed.add(bad.opId);
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(await store.pending('match')).toEqual([wrong, undo]);
      expect(await store.problems('match')).toMatchObject([{ opId: bad.opId }]);
    });

    it('an undo and its correction are in one request, or someone could take the side between', async () => {
      const { store, server, sync, add } = await setUp();
      const wrong = await add();
      await sync();
      const replaces = { eventOpId: wrong.opId };
      await store.addAll('u1', 'match', [
        ...Array.from({ length: 99 }, () => goal(1, { teamId: 'away' })),
        { kind: 'void', ...replaces },
        goal(2, { replaces }),
      ]);
      server.afterApply = () => {
        server.afterApply = null;
        server.give('Farai', 'home');
      };
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(server.requests.map((r) => r.ops.length)).toEqual([1, 99, 2]);
      // The goal still counts as it was, until both arrive.
      expect(server.state().homeScore).toBe(1);
      expect(await store.pending('match')).toHaveLength(2);
      expect(await sync({ take: ['home'] })).toBe('synced');
      expect(server.state().homeScore).toBe(1);
    });

    it('goes when the server has that already, though its answer to the other user was lost', async () => {
      const { store, server, sync, add } = await setUp();
      const theirs = await add(1, 'u2');
      server.afterApply = () => {
        server.afterApply = null;
        throw new Error('socket hang up');
      };
      expect(await sync({ userId: 'u2' })).toBe('offline');
      await store.add('u1', 'match', { kind: 'void', eventOpId: theirs.opId });
      // The phone has not heard of it.
      expect(await sync()).toBe('held');
      await store.savePack('u1', 'org', { ...packOf(), state: server.state() }, NOW);
      expect(await sync()).toBe('synced');
      expect(server.state().homeScore).toBe(0);
      expect(await sync({ userId: 'u2' })).toBe('synced');
      expect(server.state().homeScore).toBe(0);
    });

    it('a correction is not sent without its undo', async () => {
      const { store, server, sync, add } = await setUp();
      const wrong = await add();
      await sync();
      const replaces = { eventOpId: wrong.opId };
      const [undo, again] = (await store
        .addAll('u1', 'match', [
          { kind: 'void', ...replaces },
          ...Array.from({ length: 99 }, () => goal(1, { teamId: 'away' })),
          goal(2, { replaces }),
        ])
        .then((ops) => [ops[0], ops.at(-1)])) as [ScoringOp, ScoringOp];
      const { sync: real } = server.scoring;
      server.scoring.sync = async (org, id, input) => {
        const ops = input.ops.filter((op) => op.opId !== undo.opId);
        const answer = await real(org, id, { ...input, ops });
        return ops.length === input.ops.length
          ? answer
          : {
              ...answer,
              results: [{ opId: undo.opId, outcome: 'later' as 'held' }, ...answer.results],
            };
      };
      expect(await sync()).toBe('offline');
      expect(await store.pending('match')).toEqual([undo, again]);
      server.scoring.sync = real;
      expect(await sync()).toBe('synced');
      expect(server.state().homeScore).toBe(1);
    });
  });

  describe('taking a part', () => {
    it('take is used once, and not repeated after a lost answer', async () => {
      const { store, server, sync, add } = await setUp();
      server.give('Other', 'home');
      for (let i = 0; i < 101; i++) await add();
      server.afterApply = () => {
        server.afterApply = null;
        // Somebody else takes it while the answer is lost.
        server.give('Third', 'home');
        throw new Error('socket hang up');
      };
      expect(await sync({ take: ['home'] })).toBe('offline');
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(takes(server)).toEqual([['home'], undefined, undefined]);
      expect(server.seats.get('home')?.userId).toBe('Third');
      expect(await store.pending('match')).toHaveLength(1);
      expect(await sync({ take: ['home'] })).toBe('synced');
    });

    it('works with nothing to send, and its answer counts', async () => {
      const { store, server, sync } = await setUp();
      server.give('Other', 'home', 'away', 'clock');
      expect(await sync({ take: ['home', 'clock'] })).toBe('synced');
      expect(server.requests).toMatchObject([{ take: ['home', 'clock'], ops: [] }]);
      const state = (await store.pack('match', 'u1'))?.state;
      expect(state?.seats.map((s) => [s.side, s.deviceId])).toEqual([
        ['home', 'phone'],
        ['away', 'phone of Other'],
      ]);
      expect(state?.clockPhone?.deviceId).toBe('phone');
    });

    it.each([
      ['no state', { results: [], state: null }],
      ['nothing', undefined],
    ])('with nothing to send, an answer with %s is none', async (_, body) => {
      const { store, server, time } = await setUp();
      const api = { scoring: { ...server.scoring, sync: async () => body as never } };
      const input = { store, api, deviceId: 'phone', fixtureId: 'match', userId: 'u1' };
      expect(await syncMatch({ ...input, take: ['home'], now: time.now })).toBe('offline');
    });

    it('a request without operations that cannot be read is not repeated', async () => {
      const { server, sync } = await setUp();
      server.faults.push(() => new ApiError(400, 'scoring.invalid', { path: 'ops' }));
      expect(await sync({ take: ['home'] })).toBe('offline');
      expect(server.requests).toHaveLength(1);
    });

    it('asked for while a request is refused, it brings back what was set aside', async () => {
      const { server, sync, add } = await setUp();
      await add();
      server.give('Other', 'home');
      let joined: Promise<SyncOutcome> | undefined;
      server.afterApply = () => {
        joined ??= sync({ take: ['home'] });
      };
      const background = sync();
      expect(await background).toBe('synced');
      expect(joined).toBe(background);
      expect(takes(server)).toEqual([undefined, ['home']]);
      expect(server.applied).toHaveLength(1);
    });

    it.each(['answered', 'lost'])(
      'asked for when the last request is %s, it is still made',
      async (how) => {
        const { server, sync, add } = await setUp();
        await add();
        server.give('Other', 'away');
        server.afterApply = () => {
          server.afterApply = null;
          void sync({ take: ['away'] });
          if (how === 'lost') throw new Error('socket hang up');
        };
        expect(await sync()).toBe('synced');
        expect(takes(server)).toEqual([undefined, ['away']]);
        expect(server.seats.get('away')?.deviceId).toBe('phone');
      },
    );

    it('brings back only the parts that it names', async () => {
      const { store, server, sync, add } = await setUp();
      const home = await add();
      const other = await store.add('u1', 'match', goal(1, { teamId: 'away' }));
      server.give('Other', 'home', 'away');
      server.afterApply = () => {
        server.afterApply = null;
        void sync({ take: ['away'] });
      };
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(server.applied).toEqual([other]);
      expect(await store.pending('match')).toEqual([home]);
    });
  });

  describe('covering for a team', () => {
    async function limited() {
      const all = await setUp();
      const { server, store, time } = all;
      server.rights.set('u1', { linked: ['home'] });
      const own = ['home' as const];
      const pack = { ...packOf(), mySides: own, teamSides: own };
      await store.savePack('u1', 'org', pack, time.quick());
      const cover = (fields: object = {}) =>
        store.add('u1', 'match', goal(1, { teamId: 'away', ...fields }));
      return { ...all, cover };
    }

    const finish = { kind: 'finish' } as const;
    const awayGoal = { teamId: 'away', playerId: 'a1' };
    const lineup = (teamId: SideKey, ...ids: string[]): NewOp => ({
      kind: 'lineup',
      teamId,
      entries: ids.map((playerId) => ({ playerId, starter: true })),
    });

    it('the end of the match does not overtake the goals of the covered side', async () => {
      const { store, server, sync, add, cover } = await limited();
      await store.setSides('u1', 'match', ['home', 'away']);
      const ops = [
        await store.add('u1', 'match', clock()),
        await add(),
        await cover(),
        await cover(),
        await store.add('u1', 'match', finish),
      ];
      expect(await sync()).toBe('synced');
      expect(server.requests).toHaveLength(1);
      expect(covers(server)).toEqual([['away']]);
      expect(takes(server)).toEqual([undefined]);
      expect(server.applied).toEqual(ops);
      expect(server.state()).toMatchObject({
        homeScore: 1,
        awayScore: 2,
        officialScore: { home: 1, away: 2 },
      });
    });

    it('nor is it refused for a draw that there never was', async () => {
      const { store, server, sync, add, cover } = await limited();
      await store.setSides('u1', 'match', ['home', 'away']);
      server.rule = ({ kind }) => {
        const { homeScore, awayScore } = server.state();
        return kind === 'finish' && homeScore === awayScore ? 'results.drawNotAllowed' : null;
      };
      await add();
      await cover();
      await cover();
      await store.add('u1', 'match', finish);
      expect(await sync()).toBe('synced');
      expect(await store.problems('match')).toEqual([]);
      expect(server.state().officialScore).toEqual({ home: 1, away: 2 });
    });

    it('nor is a lineup refused for a player who has left the other one', async () => {
      const { store, server, sync } = await limited();
      await store.setSides('u1', 'match', ['home', 'away']);
      const players = new Map<string, string[]>([['away', ['x', 'y']]]);
      server.rule = (op) => {
        if (op.kind !== 'lineup') return null;
        const ids = op.entries.map((e) => e.playerId);
        const others = players.get(op.teamId === 'home' ? 'away' : 'home') ?? [];
        if (ids.some((id) => others.includes(id))) return 'results.duplicatePlayer';
        players.set(op.teamId, ids);
        return null;
      };
      await store.add('u1', 'match', lineup('away', 'y'));
      await store.add('u1', 'match', lineup('home', 'x'));
      expect(await sync()).toBe('synced');
      expect(await store.problems('match')).toEqual([]);
      expect(server.applied).toHaveLength(2);
      expect(server.requests).toHaveLength(1);
    });

    it('of more than 100 operations, the end still comes last', async () => {
      const { store, server, sync, add, cover } = await limited();
      await store.setSides('u1', 'match', ['home', 'away']);
      for (let i = 0; i < 70; i++) {
        await add();
        await cover(awayGoal);
        await cover(awayGoal);
      }
      const last = await store.add('u1', 'match', finish);
      expect(await sync()).toBe('synced');
      expect(sentIds(server).map((ids) => ids.length)).toEqual([100, 100, 11]);
      expect(covers(server)).toEqual([['away'], ['away'], ['away']]);
      expect(server.applied.at(-1)).toEqual(last);
      expect(server.state().officialScore).toEqual({ home: 70, away: 140 });
    });

    it('is named with every request that has something for that side, and no other', async () => {
      const { store, server, sync, add, cover } = await limited();
      await store.setSides('u1', 'match', ['home', 'away']);
      await add();
      await sync();
      const goalOf = await cover();
      await sync();
      await store.add('u1', 'match', { kind: 'void', eventOpId: goalOf.opId });
      await sync();
      await store.add('u1', 'match', { kind: 'lineup', teamId: 'away', entries: [] });
      await sync();
      expect(covers(server)).toEqual([undefined, ['away'], ['away'], ['away']]);
      expect(server.applied).toHaveLength(4);
      expect(server.seats.get('away')).toMatchObject({ deviceId: 'phone', kind: 'covering' });
    });

    it('a side that was refused is not named again in the run, but in the next', async () => {
      const { store, server, sync, add, cover } = await limited();
      await store.setSides('u1', 'match', ['home', 'away']);
      server.give('Other', 'away');
      const op = await cover();
      let later: ScoringOp[] = [];
      // Free again by the next request: what comes later must not arrive first.
      server.afterApply = async () => {
        server.afterApply = null;
        server.seats.delete('away');
        later = [await add(), await cover()];
      };
      expect(await sync()).toEqual({ taken: [], forbidden: ['away'] });
      expect(covers(server)).toEqual([['away'], undefined]);
      expect(server.applied).toEqual([later[0]]);
      expect(await sync()).toBe('synced');
      expect(server.applied).toEqual([later[0], op, later[1]]);
    });

    it('a lineup does not name a side that was just refused as taken', async () => {
      const { store, server, sync, cover } = await limited();
      await store.setSides('u1', 'match', ['away']);
      // An admin has linked the user since, which this phone has not heard.
      server.rights.set('u1', { linked: ['home', 'away'] });
      server.give('Other', 'away');
      const op = await cover();
      server.afterApply = async () => {
        server.afterApply = null;
        server.seats.delete('away');
        await store.add('u1', 'match', lineup('away', 'a1'));
      };
      expect(await sync()).toEqual({ taken: ['away'], forbidden: [] });
      expect(covers(server)).toEqual([['away'], undefined]);
      expect(server.seats.has('away')).toBe(false);
      expect(await store.pending('match')).toEqual([op]);
    });

    it('a malformed operation does not stand in its way', async () => {
      const { store, server, sync, cover } = await limited();
      await store.setSides('u1', 'match', ['away']);
      const [first, bad, last] = [await cover(), await cover(), await cover()];
      server.malformed.add(bad.opId);
      expect(await sync()).toBe('synced');
      expect(server.applied).toEqual([first, last]);
      expect((await store.problems('match')).map((p) => p.opId)).toEqual([bad.opId]);
    });

    it('a side is free again once whoever covered it has no side here', async () => {
      const { store, server, sync, cover } = await limited();
      await store.setSides('u1', 'match', ['away']);
      server.rights.set('Other', { linked: ['home'] });
      server.give('Other', 'away');
      const op = await cover();
      expect(await sync()).toEqual({ taken: [], forbidden: ['away'] });
      server.rights.set('Other', { linked: [] });
      expect(await sync()).toBe('synced');
      expect(server.applied).toEqual([op]);
      expect(server.seats.get('away')).toMatchObject({ deviceId: 'phone', kind: 'covering' });
    });

    it("does not take the side from the same user's other phone", async () => {
      const { store, server, sync, cover } = await limited();
      await store.setSides('u1', 'match', ['away']);
      const op = await cover();
      const take = { deviceId: 'tablet', take: ['away' as const], sentAt: SERVER_NOW, ops: [] };
      await server.scoring.sync('org', 'match', take);
      expect(await sync()).toEqual({ taken: [], forbidden: ['away'] });
      expect(server.seats.get('away')).toMatchObject({ deviceId: 'tablet', kind: 'covering' });
      expect(await store.pending('match')).toEqual([op]);
      // Only the person can say so.
      expect(await sync({ take: ['away'] })).toBe('synced');
      expect(server.seats.get('away')?.deviceId).toBe('phone');
    });

    it('nor from the team, once an admin has linked the user to it', async () => {
      const { store, server, sync, cover } = await limited();
      await store.setSides('u1', 'match', ['away']);
      const op = await cover();
      server.rights.set('u1', { linked: ['home', 'away'] });
      server.rights.set('Coach', { linked: ['away'] });
      server.give('Coach', 'away');
      expect(await sync()).toEqual({ taken: ['away'], forbidden: [] });
      expect(server.seats.get('away')?.userId).toBe('Coach');
      expect(await store.pending('match')).toEqual([op]);
    });

    it('nor when another user of the phone saved the match last', async () => {
      const { store, server, sync, add, cover, time } = await limited();
      server.rights.set('u2', { linked: ['away'] });
      server.rights.set('Coach', { linked: ['home'] });
      const theirs = ['away' as const];
      await store.savePack(
        'u2',
        'org',
        { ...packOf(), mySides: theirs, teamSides: theirs },
        time.quick(),
      );
      await store.setSides('u1', 'match', ['home', 'away']);
      const op = await add();
      await cover();
      server.give('Coach', 'home');
      // It covers the free side, and leaves the other one where it is.
      expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
      expect(server.seats.get('home')?.userId).toBe('Coach');
      expect(server.seats.get('away')).toMatchObject({ userId: 'u1', kind: 'covering' });
      expect(await store.pending('match')).toEqual([op]);
    });

    it('a side that somebody has stays there, and one that was not chosen is not named', async () => {
      const { store, server, sync, cover } = await limited();
      const op = await cover();
      expect(await sync()).toEqual({ taken: [], forbidden: ['away'] });
      await store.setSides('u1', 'match', ['away']);
      server.give('Other', 'away');
      expect(await sync({ take: ['clock'] })).toEqual({ taken: [], forbidden: ['away'] });
      expect(await sync()).toEqual({ taken: [], forbidden: ['away'] });
      expect(server.seats.get('away')?.userId).toBe('Other');
      expect(await store.pending('match')).toEqual([op]);
      expect(takes(server)).toEqual([undefined, ['clock'], undefined]);
      expect(covers(server)).toEqual([undefined, ['away'], ['away']]);
    });
  });

  it('151 operations of which none gets a known outcome end after two requests', async () => {
    const { store, server, sync, add } = await setUp();
    for (let i = 0; i < 151; i++) await add();
    server.scoring.sync = async (_, __, { ops }) => {
      server.requests.push({} as never);
      const results = ops.map(({ opId }) => ({ opId, outcome: 'later' as 'held' }));
      return { results, state: server.state() };
    };
    expect(await sync()).toBe('offline');
    expect(server.requests).toHaveLength(2);
    expect(await store.pending('match')).toHaveLength(151);
  });

  it('shows a result that an admin typed meanwhile, without another request', async () => {
    const { server, sync, add, store, score } = await setUp();
    await add();
    await store.add('u1', 'match', { kind: 'finish' });
    server.typed = true;
    expect(await sync()).toBe('synced');
    expect(server.requests).toHaveLength(1);
    expect(await score()).toEqual({ home: 5, away: 4 });
  });

  describe('a match that an admin called off', () => {
    const finish = { kind: 'finish' } as const;
    const kinds = (server: FakeServer) =>
      server.requests.map((r) => [...new Set(r.ops.map((o) => o.kind))].sort().join());

    it('keeps what is held, asks once, and sends it all after Reinstate', async () => {
      const { store, server, sync, add, score } = await setUp();
      server.status = 'POSTPONED';
      const ops = [
        await store.add('u1', 'match', clock()),
        await add(1),
        await store.add('u1', 'match', finish),
      ];
      expect(await sync()).toBe('held');
      expect(server.requests).toHaveLength(1);
      expect(await store.pending('match')).toEqual(ops);
      expect(await store.problems('match')).toEqual([]);
      expect(await store.unsentCount('u1')).toBe(3);
      // The scorer goes on seeing what they logged.
      expect((await store.pack('match', 'u1'))?.state.status).toBe('POSTPONED');
      expect(await score()).toEqual({ home: 1, away: 0 });

      server.status = 'SCHEDULED';
      server.afterApply = () => {
        throw new Error('socket hang up');
      };
      expect(await sync()).toBe('offline');
      server.afterApply = null;
      expect(await sync()).toBe('synced');
      expect(server.applied).toEqual(ops);
      expect(await store.pending('match')).toEqual([]);
      expect(await score()).toEqual({ home: 1, away: 0 });
    });

    it('sends the lineups of a postponed match, wherever they are in the queue', async () => {
      const { store, server, sync, add } = await setUp();
      server.status = 'POSTPONED';
      for (let i = 0; i < 120; i++) await add();
      const last = await store.add('u1', 'match', {
        kind: 'lineup',
        teamId: 'home',
        entries: [],
      });
      expect(await sync()).toBe('held');
      expect(server.applied).toEqual([last]);
      expect(kinds(server)).toEqual(['event', 'lineup']);
      expect(await store.pending('match')).toHaveLength(120);
    });

    it('of more than 100 on an abandoned match, every action arrives, and nothing overtakes', async () => {
      const { store, server, sync, add } = await setUp();
      server.status = 'ABANDONED';
      const ending: ScoringOp[] = [];
      for (let i = 0; i < 230; i++) {
        if (i % 2 === 0) ending.push(await store.add('u1', 'match', clock({ elapsedMs: i })));
        else await add();
      }
      ending.push(await store.add('u1', 'match', finish));
      // An admin reinstates it between two requests of the run.
      server.afterApply = () => {
        server.status = 'LIVE';
      };
      expect(await sync()).toBe('held');
      expect(server.events).toHaveLength(115);
      expect(kinds(server)).toEqual(['clock,event', 'event']);
      expect(await store.pending('match')).toEqual(ending);
      expect(await sync()).toBe('synced');
      expect(server.applied.filter((o) => o.kind !== 'event')).toEqual(ending);
      expect(server.events).toHaveLength(115);
    });

    it('a goal logged while the clock is held still goes out', async () => {
      const { store, server, sync, add } = await setUp();
      server.status = 'ABANDONED';
      const kept = await store.add('u1', 'match', clock());
      expect(await sync()).toBe('held');
      const late = await add();
      expect(await sync()).toBe('held');
      expect(server.applied).toEqual([late]);
      expect(await store.pending('match')).toEqual([kept]);
    });

    it('what is held can be deleted, and then nothing waits', async () => {
      const { store, server, sync, add } = await setUp();
      server.status = 'POSTPONED';
      await add();
      expect(await sync()).toBe('held');
      await store.discardUnsent('u1');
      expect(await sync()).toBe('synced');
      expect(server.requests).toHaveLength(1);
    });
  });

  it('an outcome that this version does not know keeps the operation, without a loop', async () => {
    const { store, server, sync, add } = await setUp();
    const [odd] = [await add(1), await add(2)];
    const api = server.scoring.sync;
    server.scoring.sync = async (...args) => {
      const answer = await api(...args);
      const results = answer.results.map((r) =>
        r.opId === odd.opId ? { opId: r.opId, outcome: 'later' as 'applied' } : r,
      );
      return { ...answer, results };
    };
    expect(await sync()).toBe('offline');
    expect(server.requests).toHaveLength(1);
    expect(await store.pending('match')).toEqual([odd]);
    expect(await store.problems('match')).toEqual([]);
  });

  it("an answer that is handled late does not set the match's clock back", async () => {
    const { store, server, sync, time } = await setUp();
    await store.add('u1', 'match', clock());
    server.afterApply = () => {
      // The phone sleeps between the server's answer and its own next step.
      time.at += 20 * MINUTE;
    };
    await sync();
    expect((await store.pack('match', 'u1'))?.serverAheadMs).toBe(0);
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

describe('joining', () => {
  it('gets a free side before anything is logged for it, and never one of another phone', async () => {
    const { store, server, sync, time } = await setUp();
    server.give('u2', 'home');
    expect(await sync({ join: ['home', 'away'] })).toBe('synced');
    expect(server.requests).toHaveLength(1);
    expect(covers(server)).toEqual([['home', 'away']]);
    expect(takes(server)).toEqual([undefined]);
    expect(server.seats.get('home')).toMatchObject({ deviceId: 'phone of u2' });
    expect(server.seats.get('away')).toMatchObject({ deviceId: 'phone' });
    // The phone knows both from the answer, and asks for nothing more by itself.
    expect((await store.pack('match', 'u1'))?.state.seats).toHaveLength(2);
    time.at += MINUTE;
    expect(await sync()).toBe('synced');
    expect(server.requests).toHaveLength(1);
  });

  it('goes with what waits, also when that is sent one by one', async () => {
    const { store, server, sync, add } = await setUp();
    const [bad] = [await add(1), await add(2)];
    server.malformed.add(bad.opId);
    expect(await sync({ join: ['away'] })).toBe('synced');
    expect(covers(server).at(1)).toEqual(['away']);
    expect(server.seats.get('away')).toMatchObject({ deviceId: 'phone' });
    expect(await store.pending('match')).toEqual([]);
  });
});
