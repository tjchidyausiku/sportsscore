import type { ScoringOp, ScoringState, Seat, SideKey, SignOff } from '@ss/sdk';
import { football, SPORTS } from '@ss/sports';
import type { SportDefinition } from '@ss/sport-engine';
import { describe, expect, it } from 'vitest';
import { isHeld, project, sidesOfOp, syncMatch, type NewOp, type StoredPack } from '../src';
import { eventOf, flag, goal, newId, newStore, packOf, SERVER_NOW } from './fixtures';
import { FakeServer } from './server';

const op = (fields: NewOp) => ({ ...fields, opId: newId(), at: SERVER_NOW }) as ScoringOp;
const done = (side: SideKey): NewOp => ({ kind: 'done', side });
const FINISH: NewOp = { kind: 'finish' };
const typed = (fields: object = {}): NewOp => ({
  ...{ kind: 'signOff', role: 'REFEREE', name: 'R Moyo', homeScore: 1, awayScore: 0 },
  ...fields,
});
const seat = (side: SideKey, deviceId: string, doneAt: string | null = null): Seat => ({
  ...{ side, deviceId, name: '', kind: 'team', doneAt },
});
const signed = (role: SignOff['role']): SignOff => ({
  ...{ role, method: role === 'LEAGUE' ? 'league' : 'account', name: 'Farai', userId: 'u' },
  ...{ reason: null, signedAt: '2027-04-03T15:00:00.000Z' },
});
const HASH = 'a'.repeat(64);
const OVER: Partial<ScoringState> = {
  ...{ status: 'COMPLETED', period: 2, resultSource: 'EVENTS', twoTeam: true },
  ...{ officialScore: { home: 1, away: 0 }, recordHash: HASH, verification: 'provisional' },
  events: [eventOf(1, { clientId: 'home-goal' })],
  seats: [seat('home', 'phone', '2027-04-03T14:50:00.000Z'), seat('away', 'other')],
};
const CONFIRMED: Partial<ScoringState> = {
  ...{ ...OVER, verification: 'confirmed', signOffs: [signed('HOME_TEAM'), signed('AWAY_TEAM')] },
};
const LEAGUE: Partial<ScoringState> = {
  ...{ ...OVER, verification: 'league', signOffs: [signed('LEAGUE')] },
};
const ONE_PHONE: Partial<ScoringState> = {
  ...{ ...OVER, twoTeam: false, seats: [], recordHash: null, verification: 'onePhone' },
  signOffs: [{ ...signed('REFEREE'), method: 'typed', userId: null }],
};

/** What the home team's phone shows, with this unsent. */
function show(
  state: Partial<ScoringState>,
  ops: NewOp[] = [],
  {
    mySides = ['home'],
    teamSides = mySides,
    def = football,
  }: { mySides?: SideKey[]; teamSides?: SideKey[]; def?: SportDefinition } = {},
) {
  const pack: StoredPack = {
    ...packOf('match', state),
    ...{ mySides, teamSides, orgId: 'org', serverAheadMs: 0 },
  };
  const own = ops.map(op);
  return project(def, pack, own, [], { deviceId: 'phone', sides: null, localClock: null, own });
}

describe('the result of two teams', () => {
  it('follows an entry that waits, without another finish', () => {
    const m = show(OVER, [goal(5)]);
    expect(m.official).toEqual({ home: 2, away: 0 });
    expect(m.record).toEqual({
      ...{ hash: null, verification: 'provisional', stale: false, problem: null },
    });
  });

  it('stays when the entries make no valid one, and says why', () => {
    const def = SPORTS.get('basketball') as SportDefinition;
    const entry = { type: 'freeThrow' };
    const events = [eventOf(1, entry), eventOf(2, { ...entry, teamId: 'away', playerId: 'a1' })];
    const state = { ...OVER, events: [events[0]!, { ...events[1]!, voided: true }] };
    const drawn = show(state, [{ kind: 'void', eventId: 'event-1' }], { def });
    expect(drawn.official).toEqual({ home: 1, away: 0 });
    expect(drawn.record).toMatchObject({ stale: true, problem: 'results.drawNotAllowed' });
  });

  it('of one phone waits for its finish, as before', () => {
    const m = show(ONE_PHONE, [goal(5)], { mySides: ['home', 'away'], teamSides: [] });
    expect(m.official).toEqual({ home: 1, away: 0 });
    expect(m.score).toEqual({ home: 2, away: 0 });
    expect(m).toMatchObject({ signOffs: [], record: { verification: null, stale: false } });
  });

  it('of one phone follows once a team records its side, and the typed names go', () => {
    const m = show(ONE_PHONE, [goal(5)]);
    expect(m).toMatchObject({ twoTeam: true, official: { home: 2, away: 0 }, signOffs: [] });
    expect(m.record.verification).toBe('provisional');
  });

  it('that an admin typed stays', () => {
    const state: Partial<ScoringState> = { ...OVER, resultSource: 'MANUAL', recordHash: null };
    const m = show({ ...state, verification: null }, [goal(5)]);
    expect(m).toMatchObject({ official: { home: 1, away: 0 }, record: { verification: null } });
  });
});

describe('the signatures', () => {
  it('are shown with what the server says of them', () => {
    const { signOffs, record } = show(CONFIRMED);
    expect(signOffs).toEqual(CONFIRMED.signOffs);
    expect(record).toEqual({ hash: HASH, verification: 'confirmed', stale: false, problem: null });
  });

  it.each<[string, NewOp]>([
    ['an entry', goal(5)],
    ['a void', { kind: 'void', eventId: 'event-1' }],
    ['a lineup', { kind: 'lineup', teamId: 'home', entries: [] }],
  ])('are hidden while %s waits, and there is nothing to sign', (_, change) => {
    const m = show(CONFIRMED, [change]);
    expect(m).toMatchObject({ signOffs: [], record: { hash: null, verification: 'provisional' } });
  });

  it('go with a new flag, but the record is the same', () => {
    const events = [eventOf(1), eventOf(2, { teamId: 'away', playerId: 'a1' })];
    const m = show({ ...CONFIRMED, events }, [flag({ eventId: 'event-2' })]);
    expect(m).toMatchObject({ signOffs: [], record: { hash: HASH, verification: 'provisional' } });
    // One signature alone claims nothing yet.
    const half = { ...OVER, events, signOffs: [signed('HOME_TEAM')] };
    expect(show(half, [flag({ eventId: 'event-2' })]).signOffs).toHaveLength(1);
  });

  it('stay with another finish and with `done`', () => {
    const m = show(CONFIRMED, [FINISH, done('home')]);
    expect(m.signOffs).toHaveLength(2);
    expect(m.record).toMatchObject({ hash: HASH, verification: 'confirmed' });
  });

  it('are never typed in a match of two teams', () => {
    expect(show(OVER, [typed()]).signOffs).toEqual([]);
    const { signOffs, record } = show(
      { ...ONE_PHONE, signOffs: [], verification: null },
      [typed()],
      {
        ...{ mySides: ['home', 'away'], teamSides: [] },
      },
    );
    expect(signOffs).toMatchObject([{ role: 'REFEREE', method: 'typed', userId: null }]);
    expect(record.verification).toBe('onePhone');
  });
});

describe('confirmed by the league', () => {
  it('what people with limited teams still log has no effect', () => {
    const lineup: NewOp = { kind: 'lineup', teamId: 'home', entries: [] };
    const m = show(LEAGUE, [goal(5), lineup, { kind: 'void', eventId: 'event-1' }]);
    expect(m).toMatchObject({ score: { home: 1, away: 0 }, record: { verification: 'league' } });
    expect(m.lineups.home).toHaveLength(3);
  });

  it('a neutral scorer changes it', () => {
    const m = show(LEAGUE, [goal(5)], { mySides: ['home', 'away'], teamSides: [] });
    expect(m).toMatchObject({ score: { home: 2 }, record: { verification: 'provisional' } });
  });
});

describe('done', () => {
  it('shows for the side before it is sent, also as the first thing of that team', () => {
    expect(show(OVER).done).toEqual(['home']);
    expect(show({ ...OVER, seats: [] }).done).toEqual([]);
    expect(show({ ...OVER, seats: [] }, [done('home')]).done).toEqual(['home']);
    expect(show({ twoTeam: false }, [done('home')]).done).toEqual(['home']);
  });

  it('is nothing in a match of one phone, nor for a side that another phone has', () => {
    const neutral = { mySides: ['home', 'away'] as SideKey[], teamSides: [] };
    expect(show({ twoTeam: false }, [done('home')], neutral).done).toEqual([]);
    expect(show(OVER, [done('away')]).done).toEqual(['home']);
  });

  it('of a phone that covered ends when the team takes its side back', () => {
    const covered = {
      ...seat('home', 'other', '2027-04-03T14:50:00.000Z'),
      kind: 'covering' as const,
    };
    expect(show({ ...OVER, seats: [covered] }).done).toEqual(['home']);
    expect(show({ ...OVER, seats: [covered] }, [goal(5)]).done).toEqual([]);
    expect(show({ ...OVER, seats: [covered] }, [goal(5), done('home')]).done).toEqual(['home']);
  });

  it('belongs to its side, and waits like the end of the match while it is called off', () => {
    const said = op(done('away'));
    expect(sidesOfOp(packOf(), said, [])).toEqual(['away']);
    for (const status of ['POSTPONED', 'CANCELLED', 'ABANDONED'] as const) {
      expect(isHeld(status, [said])).toBe(true);
    }
    expect(isHeld('COMPLETED', [said])).toBe(false);
  });
});

describe('done on its way', () => {
  async function setup(linked: SideKey[] = ['home', 'away']) {
    const server = new FakeServer();
    server.rights.set('u1', { linked });
    const { store, time } = await newStore();
    const save = () =>
      store.savePack(
        'u1',
        'org',
        { ...packOf('match', server.state()), mySides: linked, teamSides: linked },
        time.quick(),
      );
    await save();
    const sync = () =>
      syncMatch({
        ...{ store, api: server.client('u1'), deviceId: 'phone', fixtureId: 'match' },
        ...{ userId: 'u1', now: time.now },
      });
    const kinds = () => server.applied.map((o) => (o.kind === 'done' ? `done ${o.side}` : o.kind));
    const waiting = async () => (await store.pending('match')).map((o) => o.kind);
    return { server, store, sync, kinds, waiting };
  }

  it('goes behind the entries of its side', async () => {
    const { server, store, sync, kinds } = await setup();
    await store.addAll('u1', 'match', [goal(1), done('home')]);
    expect(await sync()).toBe('synced');
    expect(kinds()).toEqual(['event', 'done home']);
    expect([...server.done]).toEqual(['home']);
  });

  it('stays while an entry of its side does, and the other side goes', async () => {
    const { server, store, sync, kinds, waiting } = await setup();
    server.give('u2', 'home');
    await store.addAll('u1', 'match', [
      ...[goal(1), done('home')],
      ...[goal(2, { teamId: 'away', playerId: 'a1' }), done('away')],
    ]);
    expect(await sync()).toEqual({ taken: ['home'], forbidden: [] });
    expect(kinds()).toEqual(['event', 'done away']);
    expect(await waiting()).toEqual(['event', 'done']);
  });

  it('stays while an entry waits for what another user of the phone has not sent', async () => {
    const { store, sync, kinds, waiting } = await setup();
    const theirs = await store.add('u2', 'match', goal(1));
    await store.addAll('u1', 'match', [{ kind: 'void', eventOpId: theirs.opId }, done('home')]);
    await sync();
    expect(kinds()).toEqual([]);
    expect(await waiting()).toEqual(['event', 'void', 'done']);
  });

  it('stays when nobody here knows which side an earlier entry is of', async () => {
    const { store, sync, kinds } = await setup();
    const theirs = await store.add('u2', 'match', goal(1, { teamId: 'nobody' }));
    await store.addAll('u1', 'match', [{ kind: 'void', eventOpId: theirs.opId }, done('home')]);
    await sync();
    expect(kinds()).toEqual([]);
  });

  it('a typed name that has to wait for a right keeps nothing else back', async () => {
    const { server, store, sync, kinds, waiting } = await setup(['away']);
    server.status = 'LIVE';
    // More than fit in one request: the end of the match goes with the second.
    const goals = Array.from({ length: 100 }, () => goal(2, { teamId: 'away' }));
    await store.addAll('u1', 'match', [typed(), ...goals, FINISH]);
    expect(await sync()).toBe('notAllowed');
    expect(kinds().at(-1)).toBe('finish');
    expect(await waiting()).toEqual(['signOff']);
  });

  it('of a match that was called off, it waits for that first', async () => {
    const { server, store, sync, waiting } = await setup(['away']);
    server.status = 'ABANDONED';
    await store.addAll('u1', 'match', [typed(), FINISH]);
    expect(await sync()).toBe('held');
    expect(await waiting()).toEqual(['signOff', 'finish']);
  });

  it('a match kept by an earlier version has nothing to sign', async () => {
    const { store, time } = await newStore();
    const old: Partial<ScoringState> = packOf().state;
    for (const key of ['recordHash', 'verification', 'resultStale', 'resultProblem'] as const) {
      delete old[key];
    }
    await store.savePack('u1', 'org', { ...packOf(), state: old as ScoringState }, time.quick());
    const pack = (await store.pack('match', 'u1')) as StoredPack;
    expect(project(football, pack, []).record).toEqual({
      ...{ hash: null, verification: null, stale: false, problem: null },
    });
  });
});
