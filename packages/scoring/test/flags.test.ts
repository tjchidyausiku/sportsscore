import type { MatchFlag, ScoringOp, ScoringState, Seat, SideKey } from '@ss/sdk';
import { football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import {
  isHeld,
  isNote,
  project,
  sidesOfOp,
  syncMatch,
  type LocalFlag,
  type NewOp,
  type StoredPack,
  type ThisPhone,
} from '../src';
import {
  eventOf,
  flag,
  flagOf,
  goal,
  MINUTE,
  missing,
  newId,
  newStore,
  packOf,
  SERVER_NOW,
} from './fixtures';
import { FakeServer } from './server';

const op = (fields: NewOp) => ({ ...fields, opId: newId(), at: SERVER_NOW }) as ScoringOp;
const withdraw = (raised: Pick<ScoringOp, 'opId'>) =>
  op({ kind: 'withdrawFlag', flagOpId: raised.opId });
const seat = (side: SideKey, deviceId: string, kind: Seat['kind'] = 'team'): Seat => ({
  side,
  deviceId,
  name: 'Farai',
  kind,
  doneAt: null,
});
const THEIRS = eventOf(1, { teamId: 'away', clientId: 'their-goal' });
/** The home team's phone, in a match whose away team has logged a goal on another one. */
const stored = (state: Partial<ScoringState> = {}, mySides: SideKey[] = ['home']): StoredPack => ({
  ...packOf('match', {
    events: [THEIRS],
    seats: [seat('home', 'phone'), seat('away', 'other')],
    twoTeam: true,
    ...state,
  }),
  mySides,
  teamSides: mySides,
  orgId: 'org',
  serverAheadMs: 0,
});
const show = (pack: StoredPack, ops: ScoringOp[], fields: Partial<ThisPhone> = {}) =>
  project(football, pack, ops, [], {
    deviceId: 'phone',
    sides: null,
    localClock: null,
    own: ops,
    ...fields,
  });
const outcomes = (flags: readonly LocalFlag[]) => flags.map((f) => f.outcome);

describe('flags that wait', () => {
  it('show with what they are about, before the server has them', () => {
    const wrong = op(flag({ eventOpId: 'their-goal' }, { note: ' Offside ' }));
    const lost = op(missing());
    const m = show(stored(), [wrong, lost]);
    expect(m.flags).toEqual([
      {
        opId: wrong.opId,
        flagId: null,
        bySide: 'home',
        about: { opId: 'their-goal', eventId: 'event-1' },
        missing: null,
        note: 'Offside',
        outcome: 'open',
        decidedBy: null,
        sent: false,
      },
      {
        opId: lost.opId,
        flagId: null,
        bySide: 'home',
        about: null,
        missing: { type: 'goal', period: 1, clockMs: 5 * MINUTE },
        note: null,
        outcome: 'open',
        decidedBy: null,
        sent: false,
      },
    ]);
    // It is only said: the score stays, and so does what was signed.
    expect(m.score).toEqual({ home: 0, away: 1 });
    expect(m.timeline).toHaveLength(1);
  });

  it('leave a finished match and its sign-offs as they are', () => {
    const signOffs = [
      {
        role: 'REFEREE' as const,
        method: 'typed' as const,
        name: 'R',
        userId: null,
        reason: null,
        appointedName: null,
        side: null,
        signedAt: 'then',
      },
    ];
    const m = show(stored({ status: 'COMPLETED', signOffs }), [
      op(flag({ eventId: 'event-1' })),
      op(missing()),
    ]);
    expect(m).toMatchObject({ status: 'COMPLETED', signOffs });
    expect(outcomes(m.flags)).toEqual(['open', 'open']);
  });

  it('are shown once when the answer was lost', () => {
    const wrong = op(flag({ eventId: 'event-1' }));
    const there = flagOf(1, { opId: wrong.opId, about: 'event-1' });
    expect(show(stored({ flags: [there] }), [wrong]).flags).toMatchObject([
      { flagId: 'flag-1', sent: true, about: { opId: 'their-goal', eventId: 'event-1' } },
    ]);
  });

  it('a second one about the same entry is none, and taking it back takes the first back', () => {
    const there = flagOf(1, { about: 'event-1' });
    const again = op(flag({ eventId: 'event-1' }));
    const pack = stored({ flags: [there] });
    expect(show(pack, [again]).flags).toHaveLength(1);
    expect(outcomes(show(pack, [again, withdraw(again)]).flags)).toEqual(['withdrawn']);
    // Taken back, the entry may be flagged again.
    const third = op(flag({ eventId: 'event-1' }));
    expect(outcomes(show(pack, [withdraw(there), third]).flags)).toEqual(['withdrawn', 'open']);
  });

  it.each<[string, Partial<ScoringState>, NewOp]>([
    ['on an own entry', { events: [eventOf(1)] }, flag({ eventId: 'event-1' })],
    ['on an entry that nobody knows', {}, flag({ eventId: 'event-9' })],
    ['in a match of one phone', { twoTeam: false, seats: [] }, flag({ eventId: 'event-1' })],
    ['when this phone has both sides', { seats: [seat('away', 'phone')] }, missing()],
    [
      'that an admin has settled',
      { flags: [flagOf(1, { about: 'event-1', outcome: 'dismissed' })] },
      flag({ eventId: 'event-1' }),
    ],
    ['for a side that another phone has', { seats: [seat('home', 'other')] }, missing()],
    ['with a note that is too long', {}, missing({ note: 'x'.repeat(201) })],
    [
      'with an action that the sport has not',
      {},
      missing({ missing: { type: 'try', period: 1, clockMs: 0 } }),
    ],
    [
      'in a period that the sport has not',
      {},
      missing({ missing: { type: 'goal', period: 99, clockMs: 0 } }),
    ],
  ])('%s have no effect', (_, state, wrong) => {
    const pack = stored(state);
    // The league's scorer, who is of no team.
    const ops = [op(wrong)];
    const m = show({ ...pack, teamSides: state.twoTeam === false ? [] : pack.teamSides }, ops);
    expect(m.flags.filter((f) => f.outcome === 'open')).toEqual([]);
  });

  it('make a match of two teams with the side that they take', () => {
    const pack = stored({ twoTeam: false, seats: [] });
    expect(outcomes(show(pack, [op(missing())]).flags)).toEqual(['open']);
  });
});

describe('what this phone does to flags about its side', () => {
  const OURS = eventOf(1, { clientId: 'our-goal' });
  const wrong = flagOf(1, { bySide: 'away', about: 'event-1', note: 'Offside' });
  const lost = flagOf(2, {
    bySide: 'away',
    missing: { type: 'goal', period: 1, clockMs: 2 * MINUTE },
  });
  const pack = stored({ events: [OURS], flags: [wrong, lost] });

  it('voiding or correcting the entry settles it', () => {
    const undo = op({ kind: 'void', eventOpId: 'our-goal' });
    expect(outcomes(show(pack, [undo]).flags)).toEqual(['corrected', 'open']);
    const again = op(goal(3, { replaces: { eventOpId: 'our-goal' } }));
    const m = show(pack, [undo, again]);
    expect(outcomes(m.flags)).toEqual(['corrected', 'open']);
    expect(m.score.home).toBe(1);
  });

  it('adding what is missing settles it, and removing that later opens nothing', () => {
    const added = op(goal(2, { answers: 'flag-2' }));
    expect(outcomes(show(pack, [added]).flags)).toEqual(['open', 'corrected']);
    const undo = op({ kind: 'void', eventOpId: added.opId });
    expect(outcomes(show(pack, [added, undo]).flags)).toEqual(['open', 'corrected']);
  });

  it('a goal counts whatever flag it answers', () => {
    const own = flagOf(3, { bySide: 'home', missing: lost.missing });
    const withOwn = stored({ flags: [wrong, own] });
    for (const answers of ['flag-1', 'flag-3', 'nothing']) {
      const m = show(withOwn, [op(goal(2, { answers }))]);
      expect(m.score.home).toBe(1);
      expect(outcomes(m.flags)).toEqual(['open', 'open']);
    }
  });

  it('a flag that arrives for an entry already removed is settled', () => {
    const gone = stored({ events: [{ ...THEIRS, voided: true }] });
    expect(outcomes(show(gone, [op(flag({ eventId: 'event-1' }))]).flags)).toEqual(['corrected']);
  });
});

describe('what hangs together', () => {
  it('a flag belongs to the side that flags, and so does taking it back', () => {
    const pack = stored({ flags: [flagOf(1, { bySide: 'away', opId: 'theirs' })] });
    const wrong = op(flag({ eventId: 'event-1' }));
    expect(sidesOfOp(pack, wrong, [])).toEqual(['home']);
    expect(sidesOfOp(pack, withdraw(wrong), [wrong])).toEqual(['home']);
    expect(sidesOfOp(pack, withdraw({ opId: 'theirs' }), [])).toEqual(['away']);
    expect(sidesOfOp(pack, withdraw({ opId: 'nobody' }), [])).toEqual([]);
  });

  it('flags wait with the actions while the match is called off, and not when it is abandoned', () => {
    const ops = [op(missing()), withdraw({ opId: 'x' })];
    for (const one of ops) {
      expect(isHeld('POSTPONED', [one])).toBe(true);
      expect(isHeld('ABANDONED', [one])).toBe(false);
    }
  });

  it('a note is a short text without line breaks', () => {
    expect(['x', ' x ', 'x'.repeat(200)].map(isNote)).toEqual([true, true, true]);
    expect(['x'.repeat(201), 'a\nb', 'a\u0000'].map(isNote)).toEqual([false, false, false]);
  });
});

describe('flags on their way', () => {
  async function setUp() {
    const { store, time } = await newStore();
    const server = new FakeServer();
    server.rights.set('u1', { linked: ['home'] });
    server.rights.set('u2', { linked: ['away'] });
    await server.client('u2').scoring.sync('org', 'match', {
      deviceId: 'other',
      sentAt: SERVER_NOW,
      ops: [op(goal(1, { teamId: 'away' }))],
    });
    const save = (userId: string) =>
      store.savePack(
        userId,
        'org',
        {
          ...packOf('match', server.state()),
          mySides: server.mySides(userId),
          teamSides: server.teamSides(userId),
        },
        time.quick(),
      );
    await save('u1');
    const sync = () =>
      syncMatch({
        store,
        api: server.client('u1'),
        deviceId: 'phone',
        fixtureId: 'match',
        userId: 'u1',
        now: time.now,
      });
    const add = (...ops: NewOp[]) => store.addAll('u1', 'match', ops);
    return { store, server, save, sync, add };
  }
  const said = (flags: readonly MatchFlag[]) => flags.map((f) => f.outcome);

  it('are sent in order, and a goal goes on whatever becomes of them', async () => {
    const { store, server, sync, add } = await setUp();
    const [raised] = await add(
      flag({ eventId: 'event-1' }),
      missing({ missing: { type: 'goal', period: 1, clockMs: 0 } }),
      flag({ eventId: 'event-9' }),
      goal(),
    );
    await add({ kind: 'withdrawFlag', flagOpId: raised?.opId as string });
    expect(await sync()).toBe('synced');
    expect(said(server.flags)).toEqual(['withdrawn', 'open']);
    expect(server.state()).toMatchObject({ homeScore: 1, awayScore: 1 });
    expect((await store.problems('match')).map((p) => p.error)).toEqual(['results.eventNotFound']);
  });

  it('taking one back is not sent before the flag', async () => {
    const { store, server, save, sync, add } = await setUp();
    await add(goal());
    await sync();
    server.give('u3', 'home');
    const [raised] = await add(flag({ eventId: 'event-1' }));
    await add({ kind: 'withdrawFlag', flagOpId: raised?.opId as string });
    expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
    expect(await store.pending('match')).toHaveLength(2);
    // It is seen that neither would have an effect, and that both go with the side.
    await save('u1');
    await store.discardSide('u1', 'match', 'home');
    expect(await store.pending('match')).toEqual([]);
  });

  it('a flag whose answer was lost does not keep back its withdrawal', async () => {
    const { store, server, save, sync, add } = await setUp();
    const [raised] = await add(flag({ eventId: 'event-1' }));
    server.afterApply = () => {
      throw new Error('socket hang up');
    };
    expect(await sync()).toBe('offline');
    server.afterApply = null;
    await save('u1');
    await add({ kind: 'withdrawFlag', flagOpId: raised?.opId as string });
    expect(await sync()).toBe('synced');
    expect(said(server.flags)).toEqual(['withdrawn']);
    expect(await store.problems('match')).toEqual([]);
  });

  it('a match kept by a version that knew no flags has none', async () => {
    const { store, time } = await newStore();
    const old: Partial<ScoringState> = packOf().state;
    delete old.flags;
    await store.savePack('u1', 'org', { ...packOf(), state: old as ScoringState }, time.quick());
    const pack = (await store.pack('match', 'u1')) as StoredPack;
    expect(pack.state.flags).toEqual([]);
    expect(project(football, pack, []).flags).toEqual([]);
  });
});
