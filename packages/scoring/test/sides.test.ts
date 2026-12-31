import type { ScoringOp, Seat, SideKey } from '@ss/sdk';
import { football } from '@ss/sports';
import { describe, expect, it } from 'vitest';
import {
  clockAt,
  project,
  sideOfOp,
  type ClockState,
  type NewOp,
  type StoredPack,
  type ThisPhone,
} from '../src';
import { clock, eventOf, goal, HOUR, iso, MINUTE, newId, packOf, SERVER_NOW } from './fixtures';

/** This phone's clock is 3 hours ahead of the server's. */
const AHEAD = 3 * HOUR;
const NOW = SERVER_NOW + AHEAD;

const op = (fields: NewOp, at = NOW) => ({ ...fields, opId: newId(), at }) as ScoringOp;
const away = (minute = 1, fields: object = {}) => goal(minute, { teamId: 'away', ...fields });
const seat = (side: SideKey, kind: Seat['kind'] = 'team', deviceId = 'other'): Seat => ({
  side,
  deviceId,
  name: 'Farai',
  kind,
  doneAt: null,
});
const stored = (
  state: Parameters<typeof packOf>[1] = {},
  mySides: SideKey[] = ['home'],
  teamSides: SideKey[] = mySides,
): StoredPack => ({
  ...packOf('match', state),
  mySides,
  teamSides,
  orgId: 'org',
  serverAheadMs: -AHEAD,
});
const phone = (fields: Partial<ThisPhone> = {}): ThisPhone => ({
  deviceId: 'phone',
  sides: null,
  localClock: null,
  own: [],
  ...fields,
});
/** All that waits is of the signed-in user, unless `own` says otherwise. */
const show = (pack: StoredPack, pending: ScoringOp[], fields: Partial<ThisPhone> = {}) =>
  project(football, pack, pending, [], phone({ own: pending, ...fields }));

describe('sideOfOp', () => {
  const pack = stored({ events: [eventOf(1, { teamId: 'away', clientId: 'sent' })] });
  const home = op(goal());

  it.each<[string, NewOp, SideKey | null]>([
    ['a lineup', { kind: 'lineup', teamId: 'away', entries: [] }, 'away'],
    ['an event', goal(), 'home'],
    ['an event of another match', goal(1, { teamId: 'else' }), null],
    ['a void of an event that waits', { kind: 'void', eventOpId: home.opId }, 'home'],
    ['a void of an event that was sent', { kind: 'void', eventOpId: 'sent' }, 'away'],
    ["a void by the server's id", { kind: 'void', eventId: 'event-1' }, 'away'],
    ['a void of nothing known', { kind: 'void', eventOpId: 'nobody' }, null],
    ['the clock', clock(), null],
    ['a finish', { kind: 'finish' }, null],
  ])('of %s', (_, fields, side) => {
    expect(sideOfOp(pack, op(fields), [home])).toBe(side);
  });
});

describe('project: what the server would not take from this phone', () => {
  const score = (pack: StoredPack, pending: ScoringOp[], fields?: Partial<ThisPhone>) =>
    show(pack, pending, fields).score;

  it('without this phone everything is as before', () => {
    const pack = stored({
      seats: [seat('home'), seat('away')],
      clockPhone: { deviceId: 'other', name: '' },
    });
    const m = project(football, pack, [op(goal()), op(away()), op(clock({ period: 2 }))]);
    expect(m).toMatchObject({ score: { home: 1, away: 1 }, clock: { period: 2 } });
    expect(m.timeline.every((e) => e.mine)).toBe(true);
    expect(m.seats).toEqual(pack.state.seats);
    expect(m.clockPhone).toEqual({ deviceId: 'other', name: '' });
  });

  it.each<[string, Seat | null, SideKey[], SideKey[] | null, boolean]>([
    ['own and free', null, ['home'], null, true],
    ['own and on this phone', seat('home', 'team', 'phone'), ['home'], null, true],
    ['own and on another phone', seat('home'), ['home'], null, false],
    ['own and covered by another phone', seat('home', 'covering'), ['home'], null, true],
    ['own and not chosen', null, ['home'], ['away'], true],
    ["another team's", null, ['away'], null, false],
    ["another team's, chosen and free", null, ['away'], ['home'], true],
    ["another team's, chosen and taken", seat('home', 'covering'), ['away'], ['home'], false],
    ["another team's, covered here", seat('home', 'covering', 'phone'), ['away'], null, true],
    // Another user of this phone has it, for the team.
    ["another team's, on this phone", seat('home', 'team', 'phone'), ['away'], ['home'], false],
  ])('an action of a side that is %s', (_, held, mySides, sides, counts) => {
    const pack = stored({ seats: held ? [held] : [], events: [eventOf(1)] }, mySides);
    expect(score(pack, [op(goal(2))], { sides }).home).toBe(counts ? 2 : 1);
    expect(score(pack, [op({ kind: 'void', eventId: 'event-1' })], { sides }).home).toBe(
      counts ? 0 : 1,
    );
  });

  it.each<[string, Seat | null, SideKey[] | null, boolean]>([
    ['free', null, null, false],
    ['free and chosen', null, ['away'], true],
    ['taken and chosen', seat('away'), ['away'], false],
    ['covered here', seat('away', 'covering', 'phone'), null, true],
  ])('a lineup of another team that is %s', (_, held, sides, counts) => {
    const lineup = op({ kind: 'lineup', teamId: 'away', entries: [] });
    const m = show(stored({ seats: held ? [held] : [] }), [lineup], { sides });
    expect(m.lineups.away).toHaveLength(counts ? 0 : 1);
  });

  it('an action of a neutral scorer, while someone covers for the team', () => {
    const covered = stored({ seats: [seat('home', 'covering')] }, ['home', 'away'], []);
    const lineup = op({ kind: 'lineup', teamId: 'home', entries: [] });
    const m = show(covered, [op(goal()), op(away()), lineup]);
    expect(m.score).toEqual({ home: 0, away: 1 });
    // It needs no seat.
    expect(m.lineups.home).toEqual([]);
    // Once they take the side, it is on this phone.
    const here = stored({ seats: [seat('home', 'neutral', 'phone')] }, ['home', 'away'], []);
    expect(score(here, [op(goal())]).home).toBe(1);
  });

  it('what another user of the phone logged is not judged by the rights of this one', () => {
    const [theirs, mine] = [op(away()), op(goal())];
    const at = (...seats: Seat[]) => show(stored({ seats }), [theirs, mine], { own: [mine] }).score;
    expect(at()).toEqual({ home: 1, away: 1 });
    // They may be the team that gets it back.
    expect(at(seat('away', 'covering'))).toEqual({ home: 1, away: 1 });
    expect(at(seat('away'))).toEqual({ home: 1, away: 0 });
    const pack = stored({ seats: [seat('away')] });
    const lineup = op({ kind: 'lineup', teamId: 'away', entries: [] });
    expect(show(pack, [lineup], { own: [] }).lineups.away).toEqual([]);
  });

  it('a lineup of the own team counts, whoever records it', () => {
    const lineup = op({ kind: 'lineup', teamId: 'home', entries: [] });
    expect(show(stored({ seats: [seat('home')] }), [lineup]).lineups.home).toEqual([]);
  });

  it('nor does what is about such an action', () => {
    const wrong = op(goal());
    const replaces = { eventOpId: wrong.opId };
    const pending = [wrong, op({ kind: 'void', ...replaces }), op(away(2, { replaces }))];
    const pack = stored({ seats: [seat('home')] }, ['home', 'away']);
    expect(show(pack, pending)).toMatchObject({ score: { home: 0, away: 0 }, timeline: [] });
  });

  it('the clock and the end of the match, while another phone runs the clock', () => {
    const pending = [op(clock({ period: 2 })), op({ kind: 'finish' })];
    const by = (deviceId: string) => show(stored({ clockPhone: { deviceId, name: '' } }), pending);
    expect(by('other')).toMatchObject({ status: 'LIVE', official: null, clock: { period: 1 } });
    expect(by('phone')).toMatchObject({ status: 'COMPLETED', clock: { period: 2 } });
    expect(show(stored(), pending).status).toBe('COMPLETED');
  });

  it('does not show a postponed match as reinstated', () => {
    const pack = stored({ status: 'POSTPONED', seats: [seat('home')] });
    expect(show(pack, [op(goal())]).status).toBe('POSTPONED');
  });
});

describe('project: which actions are of this phone', () => {
  const events = [eventOf(1), eventOf(2, { teamId: 'away' })];
  const mine = (state: object, sides: SideKey[] | null) =>
    show(stored({ events, ...state }), [], { sides })
      .timeline.filter((e) => e.mine)
      .map((e) => e.side);

  it('those of the chosen sides, or else of its own', () => {
    expect(mine({}, null)).toEqual(['home']);
    expect(mine({}, ['away'])).toEqual(['away']);
    expect(mine({}, [])).toEqual([]);
    expect(mine({ seats: [seat('home', 'team', 'phone')] }, null)).toEqual(['home']);
  });

  it('not those of a side that another phone has', () => {
    expect(mine({ seats: [seat('home')] }, null)).toEqual([]);
    expect(mine({ seats: [seat('home', 'covering')] }, ['home', 'away'])).toEqual(['away']);
  });
});

describe("project: this phone's own clock", () => {
  const local = (fields: Partial<ClockState> = {}): ClockState => ({
    period: 1,
    running: true,
    periodEnded: false,
    elapsedMs: 0,
    anchorAt: NOW,
    ...fields,
  });
  const other = { deviceId: 'other', name: 'Farai' };

  it('an away phone without signal starts its own clock; its goal at 23:10 stays at 23:10 when the home clock arrives', () => {
    const at = NOW + 23 * MINUTE + 10_000;
    const before = stored({ status: 'SCHEDULED', period: 0 }, ['away']);
    const shown = show(before, [], { localClock: local() });
    expect(shown.status).toBe('LIVE');
    const { period, clockMs, label } = clockAt(football, shown.clock, at);
    expect(label).toBe('23:10');
    const scored = op(away(0, { playerId: 'a1', period, clockMs }), at);

    // The home phone had started 2 minutes earlier.
    const after = stored(
      {
        running: true,
        anchorAt: iso(SERVER_NOW - 2 * MINUTE),
        seats: [seat('home')],
        clockPhone: other,
      },
      ['away'],
    );
    const m = show(after, [scored], { localClock: local() });
    expect(clockAt(football, m.clock, at).label).toBe('25:10');
    expect(m.timeline).toMatchObject([{ period: 1, clockMs: 23 * MINUTE + 10_000, minute: 24 }]);
  });

  it('a local clock never overrides a later period of the server', () => {
    const period = (server: number, own: number) =>
      show(stored({ period: server, clockPhone: other }), [], {
        localClock: local({ period: own }),
      }).clock.period;
    expect(period(2, 1)).toBe(2);
    expect(period(1, 2)).toBe(2);
    const same = show(stored({ period: 2, elapsedMs: 7, clockPhone: other }), [], {
      localClock: local({ period: 2 }),
    });
    expect(same.clock.elapsedMs).toBe(7);
  });

  it('nor one that waits on this phone', () => {
    const m = show(stored({ status: 'SCHEDULED', period: 0 }), [op(clock({ elapsedMs: 5 }))], {
      localClock: local(),
    });
    expect(m.clock.elapsedMs).toBe(5);
  });

  it('is not used by the phone that runs the clock, nor once the match is over or off', () => {
    const localClock = local({ period: 2 });
    const mine = stored({ clockPhone: { deviceId: 'phone', name: '' } });
    expect(show(mine, [], { localClock }).clock.period).toBe(1);
    for (const status of ['COMPLETED', 'ABANDONED', 'POSTPONED', 'CANCELLED'] as const) {
      expect(show(stored({ status }), [], { localClock })).toMatchObject({
        status,
        clock: { period: 1 },
      });
    }
  });
});
