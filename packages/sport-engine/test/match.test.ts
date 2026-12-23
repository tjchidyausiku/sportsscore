import { describe, expect, it } from 'vitest';
import { MatchError, liveScore, onField, reduceMatch, sideResultSchema } from '../src';
import type { LineupInput, MatchEventInput, SportDefinition } from '../src';
import { footballLike } from './fixtures/football-like';
import { miniSport } from './fixtures/mini-sport';

const MIN = 60000;
let n = 0;
const ev = (
  type: string,
  side: 'home' | 'away',
  min: number,
  extra: Partial<MatchEventInput> = {},
): MatchEventInput => {
  n++;
  return { id: `e${n}`, seq: n, type, side, clockMs: min * MIN, ...extra };
};
const lineups = (): { home: LineupInput[]; away: LineupInput[] } => ({
  home: [
    { playerId: 'p1', starter: true },
    { playerId: 'p2', starter: false },
  ],
  away: [{ playerId: 'q1', starter: true }],
});
const run = (events: MatchEventInput[], def: SportDefinition = miniSport, l = lineups()) =>
  reduceMatch(def, { lineups: l, events });
const line = (s: ReturnType<typeof run>, id: string) => {
  const p = s.players.find((x) => x.playerId === id);
  if (!p) throw new Error(`no player ${id}`);
  return p;
};
const key = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(MatchError);
    return (e as MatchError).key;
  }
  throw new Error('did not throw');
};

describe('reduceMatch', () => {
  it('reduces the worked example', () => {
    const events = [
      ev('goal', 'home', 10, { playerId: 'p1' }),
      ev('sub', 'home', 60, { playerId: 'p1', secondaryPlayerId: 'p2' }),
      ev('own-goal', 'away', 70, { playerId: 'q1' }),
      ev('goal', 'home', 80, { playerId: 'p2' }),
      ev('goal', 'away', 85, { playerId: 'q1', voided: true }),
    ];
    const s = run(events);
    expect(s.home).toEqual({ score: 3, fouls: 0 });
    expect(s.away).toEqual({ score: 0, fouls: 0 });
    expect(line(s, 'p1')).toMatchObject({ minutesPlayed: 60, stats: { goals: 1 }, sentOff: false });
    expect(line(s, 'p2')).toMatchObject({ minutesPlayed: 30, stats: { goals: 1 } });
    expect(line(s, 'q1')).toMatchObject({ minutesPlayed: 90, stats: { ownGoals: 1 } });
  });

  it('red card ends minutes and flags sentOff', () => {
    const s = run([ev('red', 'home', 30, { playerId: 'p1' })]);
    expect(line(s, 'p1')).toMatchObject({ minutesPlayed: 30, sentOff: true, stats: { reds: 1 } });
  });

  it('overtime extends match length when an event falls beyond regulation', () => {
    const def = { ...miniSport, periods: { count: 2, minutes: 45, overtimeMinutes: 15 } };
    const s = run([ev('goal', 'home', 100, { playerId: 'p2' })], def);
    expect(line(s, 'q1').minutesPlayed).toBe(105);
  });

  it('no overtimeMinutes keeps regulation length; event at regulation end is not overtime', () => {
    const s = run([ev('goal', 'home', 100, { playerId: 'p1' })]);
    expect(line(s, 'q1').minutesPlayed).toBe(90);
    const def = { ...miniSport, periods: { count: 2, minutes: 45, overtimeMinutes: 15 } };
    expect(line(run([ev('goal', 'home', 90, { playerId: 'p1' })], def), 'q1').minutesPlayed).toBe(
      90,
    );
  });

  it('lineup players never brought on get 0 minutes and still appear', () => {
    const s = run([]);
    expect(s.players.map((p) => p.playerId)).toEqual(['p1', 'p2', 'q1']);
    expect(line(s, 'p2').minutesPlayed).toBe(0);
  });

  it('unknown type, including prototype names, throws results.unknownAction', () => {
    expect(key(() => run([ev('nope', 'home', 1, { playerId: 'p1' })]))).toBe(
      'results.unknownAction',
    );
    expect(key(() => run([ev('constructor', 'home', 1, { playerId: 'p1' })]))).toBe(
      'results.unknownAction',
    );
  });

  it('player not in that side lineup throws results.playerNotInLineup', () => {
    expect(key(() => run([ev('goal', 'home', 1, { playerId: 'q1' })]))).toBe(
      'results.playerNotInLineup',
    );
    expect(
      key(() => run([ev('goal', 'home', 1, { playerId: 'p1', secondaryPlayerId: 'zz' })])),
    ).toBe('results.playerNotInLineup');
  });

  it('requires a player when the action needs one', () => {
    expect(key(() => run([ev('goal', 'home', 1)]))).toBe('results.playerRequired');
  });

  it('a substitution needs both players; assist secondary is optional', () => {
    expect(key(() => run([ev('sub', 'home', 1, { playerId: 'p1' })]))).toBe(
      'results.playerRequired',
    );
    expect(key(() => run([ev('sub', 'home', 1, { secondaryPlayerId: 'p2' })]))).toBe(
      'results.playerRequired',
    );
    const s = run([ev('goal', 'home', 1, { playerId: 'p1' })]);
    expect(s.home.score).toBe(1);
  });

  it('assist credits the secondary player', () => {
    const s = run([ev('goal', 'home', 1, { playerId: 'p1', secondaryPlayerId: 'p2' })]);
    expect(line(s, 'p2').stats).toEqual({ assists: 1 });
  });

  it('side effects add to the event side', () => {
    const s = run([ev('foul', 'away', 5), ev('foul', 'away', 6)]);
    expect(s.away.fouls).toBe(2);
    expect(s.home.fouls).toBe(0);
  });

  it('scores and stats are order independent; minutes follow clockMs then seq', () => {
    // late-logged correction: high seq, early clock
    const events = [
      ev('sub', 'home', 60, { playerId: 'p1', secondaryPlayerId: 'p2' }),
      ev('sub', 'home', 30, { playerId: 'p1', secondaryPlayerId: 'p2' }),
    ];
    const s = run(events);
    expect(line(s, 'p1').minutesPlayed).toBe(30);
    expect(line(s, 'p2').minutesPlayed).toBe(60);

    const goals = [
      ev('goal', 'home', 80, { playerId: 'p2' }),
      ev('goal', 'home', 10, { playerId: 'p1' }),
      ev('own-goal', 'away', 70, { playerId: 'q1' }),
    ];
    const a = run(goals);
    const b = run([...goals].reverse());
    expect(b.home).toEqual(a.home);
    expect(b.away).toEqual(a.away);
    expect(a.home.score).toBe(3);
    expect(b.players.map((p) => [p.playerId, p.stats])).toEqual(
      a.players.map((p) => [p.playerId, p.stats]),
    );
  });

  it('rolling substitutions accumulate minutes', () => {
    const events = [
      ev('sub', 'home', 20, { playerId: 'p1', secondaryPlayerId: 'p2' }),
      ev('sub', 'home', 50, { playerId: 'p2', secondaryPlayerId: 'p1' }),
    ];
    const s = run(events);
    expect(line(s, 'p1').minutesPlayed).toBe(20 + 40);
    expect(line(s, 'p2').minutesPlayed).toBe(30);
  });

  it('sums milliseconds then floors once', () => {
    const events = [
      ev('sub', 'home', 10.5, { playerId: 'p1', secondaryPlayerId: 'p2' }),
      ev('sub', 'home', 20.25, { playerId: 'p2', secondaryPlayerId: 'p1' }),
    ];
    // p2 on 9.75 min, p1 on 10.5 + 69.75 = 80.25
    const s = run(events);
    expect(line(s, 'p2').minutesPlayed).toBe(9);
    expect(line(s, 'p1').minutesPlayed).toBe(80);
  });

  it('a sent-off player never returns; no-op subs are ignored', () => {
    const events = [
      ev('red', 'home', 30, { playerId: 'p1' }),
      ev('sub', 'home', 40, { playerId: 'p2', secondaryPlayerId: 'p1' }),
      ev('sub', 'home', 50, { playerId: 'p1', secondaryPlayerId: 'p1' }),
    ];
    const s = run(events);
    expect(line(s, 'p1').minutesPlayed).toBe(30);
    expect(line(s, 'p2').minutesPlayed).toBe(0);
  });

  it('bringing on a player who is already on is a no-op', () => {
    const l = {
      home: [
        { playerId: 'p1', starter: true },
        { playerId: 'p2', starter: true },
      ],
      away: [],
    };
    const s = run(
      [ev('sub', 'home', 30, { playerId: 'p1', secondaryPlayerId: 'p2' })],
      miniSport,
      l,
    );
    expect(line(s, 'p2').minutesPlayed).toBe(90);
    expect(line(s, 'p1').minutesPlayed).toBe(30);
  });

  it('does not mutate its inputs', () => {
    const events = [
      ev('goal', 'home', 10, { playerId: 'p1' }),
      ev('sub', 'home', 60, { playerId: 'p1', secondaryPlayerId: 'p2' }),
    ].reverse();
    const l = lineups();
    const e0 = structuredClone(events);
    const l0 = structuredClone(l);
    const deepFreeze = <T>(o: T): T => {
      if (typeof o === 'object' && o !== null) {
        Object.values(o).forEach(deepFreeze);
        Object.freeze(o);
      }
      return o;
    };
    deepFreeze(events);
    deepFreeze(l);
    run(
      events,
      deepFreeze(
        structuredClone({ ...miniSport, matchVariables: 0, fantasy: 0 }),
      ) as unknown as SportDefinition,
      l,
    );
    expect(events).toEqual(e0);
    expect(l).toEqual(l0);
  });

  it('rejects a player listed twice in one lineup or in both lineups', () => {
    const twice = {
      home: [
        { playerId: 'p1', starter: true },
        { playerId: 'p1', starter: false },
      ],
      away: [],
    };
    expect(key(() => run([], miniSport, twice))).toBe('results.duplicatePlayer');
    const both = {
      home: [{ playerId: 'p1', starter: true }],
      away: [{ playerId: 'p1', starter: true }],
    };
    expect(key(() => run([], miniSport, both))).toBe('results.duplicatePlayer');
  });

  it('own-property lookups: a stat or side field named constructor works', () => {
    const def: SportDefinition = {
      ...miniSport,
      sideFields: ['constructor'],
      actions: [
        {
          key: 'x',
          labelKey: 'x',
          requiresPlayer: true,
          secondary: null,
          effects: { side: { constructor: 2 }, player: { constructor: 3 } },
        },
      ],
    };
    const s = run([ev('x', 'home', 1, { playerId: 'p1' })], def);
    expect(s.home).toEqual(JSON.parse('{"score":0,"constructor":2}'));
    expect(line(s, 'p1').stats).toEqual(JSON.parse('{"constructor":3}'));
    expect(s.away).toEqual(JSON.parse('{"score":0,"constructor":0}'));
  });

  it('rejects invalid clocks on non-voided events only', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
      expect(key(() => run([{ ...ev('goal', 'home', 1, { playerId: 'p1' }), clockMs: bad }]))).toBe(
        'results.invalidClock',
      );
    }
    expect(() =>
      run([{ ...ev('goal', 'home', 1, { playerId: 'p1', voided: true }), clockMs: Number.NaN }]),
    ).not.toThrow();
  });

  describe('overtime blocks', () => {
    const def = { ...miniSport, periods: { count: 2, minutes: 45, overtimeMinutes: 15 } };
    const q1 = (min: number, voided = false): number =>
      line(run([ev('goal', 'home', min, { playerId: 'p1', voided })], def), 'q1').minutesPlayed;
    it('voided events past regulation do not extend the match', () => {
      expect(q1(100, true)).toBe(90);
    });
    it('exact block boundary and just past it', () => {
      expect(q1(105)).toBe(105);
      expect(q1(105 + 1 / 60000)).toBe(120);
    });
    it('two blocks', () => {
      expect(q1(95)).toBe(105);
      expect(q1(110)).toBe(120);
    });
  });
});

describe('periods', () => {
  const full = (events: MatchEventInput[], periodsPlayed?: number) =>
    reduceMatch(footballLike, {
      lineups: lineups(),
      events,
      ...(periodsPlayed === undefined ? {} : { periodsPlayed }),
    });
  const goal = (min: number, period: number) => ev('goal', 'home', min, { playerId: 'p1', period });

  it('stoppage time is not extra time', () => {
    expect(line(full([goal(93, 2)]), 'q1').minutesPlayed).toBe(90);
  });

  it('extra time counts when it was played without an event', () => {
    expect(line(full([], 4), 'q1').minutesPlayed).toBe(120);
  });

  it('periodsPlayed never shortens the match the events show', () => {
    expect(line(full([goal(100, 3)], 2), 'q1').minutesPlayed).toBe(105);
    expect(line(full([], 1), 'q1').minutesPlayed).toBe(90);
  });

  it('a substitution at 45+2 splits 45 and 45', () => {
    const s = full([ev('sub', 'home', 47, { playerId: 'p1', secondaryPlayerId: 'p2', period: 1 })]);
    expect(line(s, 'p1').minutesPlayed).toBe(45);
    expect(line(s, 'p2').minutesPlayed).toBe(45);
  });

  it('events are ordered by period, then clock, then seq', () => {
    // p2 comes on at 47:00 of the first half and goes off again at 45:30 of the second.
    const s = full([
      ev('sub', 'home', 45.5, { playerId: 'p2', secondaryPlayerId: 'p1', period: 2 }),
      ev('sub', 'home', 47, { playerId: 'p1', secondaryPlayerId: 'p2', period: 1 }),
    ]);
    expect(line(s, 'p2').minutesPlayed).toBe(0);
    expect(line(s, 'p1').minutesPlayed).toBe(89);
  });

  it('refuses a period the sport cannot have', () => {
    expect(key(() => full([goal(1, 0)]))).toBe('results.invalidPeriod');
    expect(key(() => run([goal(1, 3)]))).toBe('results.invalidPeriod');
    expect(
      key(() => reduceMatch(miniSport, { lineups: lineups(), events: [], periodsPlayed: 3 })),
    ).toBe('results.invalidPeriod');
  });
});

describe('positions during the match', () => {
  const squad = (): { home: LineupInput[]; away: LineupInput[] } => ({
    home: [
      { playerId: 'p1', starter: true, position: 'WA' },
      { playerId: 'p2', starter: false, position: 'WA' },
      { playerId: 'p3', starter: true, position: 'GS' },
    ],
    away: [],
  });
  const at = (events: MatchEventInput[]) => run(events, footballLike, squad());
  const move = (min: number, position?: string) =>
    ev('move', 'home', min, { playerId: 'p1', ...(position ? { position } : {}) });
  const shot = (min: number, playerId = 'p1') => ev('shot', 'home', min, { playerId });

  it('a move takes effect from its place on the clock, not its seq', () => {
    expect(at([shot(20), move(10, 'GS')]).home.score).toBe(1);
    expect(key(() => at([move(10, 'GS'), shot(5)]))).toBe('results.positionCannotScore');
  });

  it('a voided move changes nothing', () => {
    expect(key(() => at([{ ...move(10, 'GS'), voided: true }, shot(20)]))).toBe(
      'results.positionCannotScore',
    );
  });

  it('a move needs a position of this sport', () => {
    expect(key(() => at([move(10)]))).toBe('results.positionRequired');
    expect(key(() => at([move(10, 'XX')]))).toBe('results.positionRequired');
  });

  it('a substitute takes the position of the player going off', () => {
    const sub = ev('sub', 'home', 10, { playerId: 'p3', secondaryPlayerId: 'p2' });
    const s = at([sub, shot(20, 'p2')]);
    expect(line(s, 'p2')).toMatchObject({ position: 'WA', stats: { goals: 1 } });
  });
});

describe('liveScore', () => {
  it('counts own goals for the other side, without needing lineups or players', () => {
    expect(
      liveScore(miniSport, [
        ev('goal', 'home', 1, { playerId: 'nobody' }),
        ev('goal', 'home', 2),
        ev('own-goal', 'home', 3, { playerId: 'p1' }),
        ev('goal', 'away', 4, { voided: true }),
      ]),
    ).toEqual({ home: 2, away: 1 });
  });

  it('survives unknown actions and bad values', () => {
    expect(
      liveScore(miniSport, [
        ev('nope', 'home', 1),
        ev('constructor', 'home', 1),
        ev('goal', 'middle' as 'home', 1),
        { ...ev('goal', 'away', 1), period: -3, clockMs: Number.NaN },
      ]),
    ).toEqual({ home: 0, away: 1 });
  });
});

describe('onField', () => {
  const squad = {
    home: [
      { playerId: 'p1', starter: true, position: 'GS' },
      { playerId: 'p2', starter: false },
      { playerId: 'p3', starter: true, position: 'WA' },
    ],
    away: [{ playerId: 'q1', starter: true }],
  };

  it('shows who is on, who was sent off and where each one plays now', () => {
    const state = onField(footballLike, {
      lineups: squad,
      events: [
        ev('red', 'away', 30, { playerId: 'q1' }),
        ev('sub', 'home', 20, { playerId: 'p1', secondaryPlayerId: 'p2' }),
        ev('move', 'home', 25, { playerId: 'p3', position: 'GS' }),
      ],
    });
    expect(state.home).toEqual([
      { playerId: 'p1', on: false, sentOff: false, position: 'GS' },
      { playerId: 'p2', on: true, sentOff: false, position: 'GS' },
      { playerId: 'p3', on: true, sentOff: false, position: 'GS' },
    ]);
    expect(state.away).toEqual([{ playerId: 'q1', on: false, sentOff: true }]);
  });

  it('skips what it cannot apply instead of throwing', () => {
    const state = onField(footballLike, {
      lineups: { home: squad.home } as { home: LineupInput[]; away: LineupInput[] },
      events: [
        ev('nope', 'home', 1),
        ev('red', 'away', 2, { playerId: 'q1' }),
        ev('red', 'home', 3, { playerId: 'stranger' }),
        ev('move', 'home', 4, { playerId: 'p3', position: 'XX' }),
        ev('red', 'home', 5, { playerId: 'p1', period: 0 }),
      ],
    });
    expect(state.away).toEqual([]);
    expect(state.home.map((p) => [p.playerId, p.on, p.position])).toEqual([
      ['p1', false, 'GS'],
      ['p2', false, undefined],
      ['p3', true, 'WA'],
    ]);
  });
});

describe('sideResultSchema', () => {
  const schema = sideResultSchema(miniSport);
  it('accepts valid results', () => {
    expect(schema.safeParse({ score: 2, fouls: 0 }).success).toBe(true);
  });
  it('rejects negatives, fractions and extra keys', () => {
    expect(schema.safeParse({ score: -1, fouls: 0 }).success).toBe(false);
    expect(schema.safeParse({ score: 1.5, fouls: 0 }).success).toBe(false);
    expect(schema.safeParse({ score: 1, fouls: 0, extra: 2 }).success).toBe(false);
    expect(schema.safeParse({ score: 1 }).success).toBe(false);
  });
});
