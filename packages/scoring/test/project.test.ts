import type { ScoringOp } from '@ss/sdk';
import { basketball, football, netball, SPORTS } from '@ss/sports';
import type { SportDefinition } from '@ss/sport-engine';
import { describe, expect, it } from 'vitest';
import {
  clockAt,
  isSignOffName,
  project,
  type LocalMatch,
  type NewOp,
  type StoredPack,
} from '../src';
import {
  clock,
  eventOf,
  goal,
  HOUR,
  iso,
  MINUTE,
  newId,
  packOf,
  readRecording,
  SERVER_NOW,
  type Recording,
} from './fixtures';

/** The phone's clock is 3 hours ahead of the server's in all of these. */
const AHEAD = 3 * HOUR;
const PHONE_NOW = SERVER_NOW + AHEAD;

const stored = (...args: Parameters<typeof packOf>): StoredPack => ({
  ...packOf(...args),
  orgId: 'org',
  serverAheadMs: -AHEAD,
});
const op = (fields: NewOp, at = PHONE_NOW) => ({ ...fields, opId: newId(), at }) as ScoringOp;
const def = (sport: string) => SPORTS.list().find((s) => s.key === sport) as SportDefinition;

describe("the projection equals the server's state after syncing", () => {
  /** What the server says after `batch`, or before the first one, as the phone stores it. */
  const received = ({ pack, phoneAheadMs, batches }: Recording, batch: number): StoredPack => {
    const state = batches[batch]?.state ?? pack.state;
    const fixture = batches
      .slice(0, batch + 1)
      .flatMap((b) => b.fixture ?? [])
      .at(-1);
    return {
      ...pack,
      fixture: fixture ?? pack.fixture,
      state,
      orgId: 'org',
      serverAheadMs: -phoneAheadMs,
    };
  };

  /** The parts of a match that the server's state has too. */
  const comparable = (m: LocalMatch) => ({
    status: m.status,
    clock: m.clock,
    score: m.score,
    official: m.official,
    lineups: m.lineups,
    onField: m.onField,
    timeline: m.timeline.map(({ eventId: _, sent: __, ...rest }) => rest),
    summary: m.summary,
    problem: m.problem,
    signOffs: m.signOffs,
  });

  describe.each(['football', 'rugby', 'netball', 'basketball', 'typed-result'])('%s', (name) => {
    const recording = readRecording(name);
    const { sport, batches, phoneAheadMs, result } = recording;
    const sportDef = def(sport);

    it('from every point of the match to every later one', () => {
      for (let from = -1; from < batches.length; from++) {
        for (let to = from + 1; to < batches.length; to++) {
          // No phone can know what an admin types on the web after it last heard.
          if (batches[to]?.typed) break;
          const pending = batches.slice(from + 1, to + 1).flatMap((b) => b.ops);
          const projected = project(sportDef, received(recording, from), pending);
          const server = received(recording, to);
          const where = `${sport}: batch ${from} to ${to}`;
          expect(comparable(projected), where).toEqual(comparable(project(sportDef, server, [])));
          // And against the server's own words, not only our reading of them.
          const { state } = server;
          expect(projected.status, where).toBe(state.status);
          expect(projected.official, where).toEqual(state.officialScore);
          expect(projected.score, where).toEqual(
            state.resultSource === 'MANUAL'
              ? state.officialScore
              : { home: state.homeScore, away: state.awayScore },
          );
          expect(projected.lineups, where).toEqual(state.lineups);
          expect(projected.signOffs, where).toEqual(state.signOffs);
          expect(projected.clock, where).toEqual({
            period: state.period,
            running: state.running,
            periodEnded: state.periodEnded,
            elapsedMs: state.elapsedMs,
            anchorAt: Date.parse(state.anchorAt) + phoneAheadMs,
          });
          const byId = (list: { opId: string | null; position: string | null }[]) =>
            list.map((e) => `${e.opId} ${e.position}`).sort();
          expect(byId(projected.timeline), where).toEqual(
            byId(
              state.events
                .filter((e) => !e.voided)
                .map((e) => ({ opId: e.clientId, position: e.position })),
            ),
          );
        }
      }
    });

    it('operations that the server already answered change nothing when shown again', () => {
      const all = batches.flatMap((b) => b.ops);
      const last = received(recording, batches.length - 1);
      const again = comparable(project(sportDef, last, all));
      const server = comparable(project(sportDef, last, []));
      if (name === 'typed-result') {
        // With no finish to clear it, a sign-off that a later void removed shows again until
        // the next sync: whether that void is new cannot be told from the event.
        expect(again.signOffs.map((s) => s.role)).toEqual(['HOME_CAPTAIN', 'REFEREE']);
        again.signOffs = server.signOffs;
      }
      expect(again).toEqual(server);
    });

    it('the summary is the official result', () => {
      if (name === 'typed-result') {
        // The server keeps no player statistics for a typed result.
        const last = project(sportDef, received(recording, batches.length - 1), []);
        expect(last.summary).toBeNull();
        expect(last.score).toEqual({ home: result.home.score, away: result.away.score });
        expect(result.players).toEqual([]);
        return;
      }
      const all = batches.flatMap((b) => b.ops);
      const { summary, problem } = project(sportDef, received(recording, -1), all);
      expect(problem).toBeNull();
      expect(summary?.home).toEqual(result.home);
      expect(summary?.away).toEqual(result.away);
      const players = summary?.players
        .map(({ playerId, position, minutesPlayed, stats }) => ({
          playerId,
          position: position ?? null,
          minutesPlayed,
          stats,
        }))
        .sort((a, b) => (a.playerId < b.playerId ? -1 : 1));
      expect(players).toEqual(result.players);
    });
  });
});

it('the recorded netball match says which position each change was to', () => {
  const { pack, batches } = readRecording('netball');
  const all = batches.flatMap((b) => b.ops);
  const { timeline } = project(netball, { ...pack, orgId: 'org', serverAheadMs: 0 }, all);
  const changes = timeline.filter((e) => e.type === 'positionChange');
  expect(changes.map((e) => [e.playerId, e.position])).toEqual([
    ['home-2', 'WA'],
    ['home-3', 'GA'],
  ]);
  expect(timeline.find((e) => e.type === 'goal')?.position).toBeNull();
});

describe('project: the clock', () => {
  it('turns server times into phone times, however wrong the phone is', () => {
    const pack = stored('match', { running: true, anchorAt: iso(SERVER_NOW - 10 * MINUTE) });
    const m = project(football, pack, []);
    expect(m.clock.anchorAt).toBe(PHONE_NOW - 10 * MINUTE);
    expect(clockAt(football, m.clock, PHONE_NOW + MINUTE).label).toBe('11:00');
  });

  it('pausing and resuming adds up', () => {
    const at = (min: number) => PHONE_NOW + min * MINUTE;
    const m = project(football, stored(), [
      op(clock(), at(0)),
      op(clock({ running: false, elapsedMs: 10 * MINUTE }), at(10)),
      op(clock({ elapsedMs: 10 * MINUTE }), at(13)),
      op(clock({ running: false, elapsedMs: 15 * MINUTE }), at(18)),
      op(clock({ elapsedMs: 15 * MINUTE }), at(20)),
    ]);
    expect(clockAt(football, m.clock, at(25)).label).toBe('20:00');
  });

  it('finishing with the clock running stops it at that moment', () => {
    const m = project(football, stored(), [
      op(clock({ period: 2 })),
      op({ kind: 'finish' }, PHONE_NOW + 48 * MINUTE),
    ]);
    expect(m.clock).toMatchObject({ running: false, elapsedMs: 48 * MINUTE });
    const forgotten = project(football, stored(), [
      op(clock({ period: 2 })),
      op({ kind: 'finish' }, PHONE_NOW + 30 * HOUR),
    ]);
    expect(forgotten.clock.elapsedMs).toBe(3 * HOUR);
  });

  it('a match starts with its clock, or at a break, but not by setting the clock', () => {
    const scheduled = stored('match', { status: 'SCHEDULED', period: 0 });
    const status = (fields: object) => project(football, scheduled, [op(clock(fields))]).status;
    expect(status({ running: false })).toBe('SCHEDULED');
    expect(status({})).toBe('LIVE');
    expect(status({ running: false, periodEnded: true })).toBe('LIVE');
    expect(project(football, scheduled, [op(goal())]).status).toBe('LIVE');
  });
});

describe('project: events', () => {
  it('shows sent and unsent events by period, clock and then order of logging', () => {
    const first = op(goal(46));
    const second = op(goal(46, { period: 2 }));
    const third = op(goal(3));
    const web = eventOf(1, { clockMs: 3 * MINUTE });
    const m = project(football, stored('match', { events: [web], homeScore: 1 }), [
      second,
      first,
      third,
    ]);
    // The order of logging, also where the timeline has another.
    expect(m.timeline.map((e) => e.seq)).toEqual([1, 4, 3, 2]);
    expect(m.timeline.map((e) => [e.opId, e.eventId, e.sent, e.minute, e.added])).toEqual([
      [null, 'event-1', true, 4, 0],
      [third.opId, null, false, 4, 0],
      [first.opId, null, false, 45, 2],
      [second.opId, null, false, 47, 0],
    ]);
    expect(m.score).toEqual({ home: 4, away: 0 });
  });

  it('an event that reached the server while its answer was lost counts once', () => {
    const sent = op(goal());
    const pack = stored('match', {
      events: [eventOf(1, { clientId: sent.opId })],
      homeScore: 1,
    });
    const m = project(football, pack, [sent]);
    expect(m.score).toEqual({ home: 1, away: 0 });
    expect(m.timeline).toHaveLength(1);
    expect(m.timeline[0]).toMatchObject({ opId: sent.opId, eventId: 'event-1', sent: true });
  });

  it('an event without a period, from before phones scored, gets one', () => {
    const old = eventOf(1, { period: null, clockMs: 50 * MINUTE });
    const m = project(football, stored('match', { events: [old] }), []);
    expect(m.timeline[0]).toMatchObject({ period: 2, minute: 51, added: 0 });
    // Also one with a period that this version of the app does not know.
    const odd = eventOf(1, { period: 0, clockMs: 50 * MINUTE });
    const shown = project(football, stored('match', { events: [odd] }), []);
    expect(shown.timeline[0]).toMatchObject({ period: 2, minute: 51 });
  });

  it('a pending void hides its event, sent or not', () => {
    const mine = op(goal());
    const pack = stored('match', { events: [eventOf(1)], homeScore: 1 });
    const m = project(football, pack, [
      mine,
      op({ kind: 'void', eventOpId: mine.opId }),
      op({ kind: 'void', eventId: 'event-1' }),
    ]);
    expect(m.timeline).toEqual([]);
    expect(m.score).toEqual({ home: 0, away: 0 });
  });

  it('a correction does not bring back an event that someone else removed', () => {
    const removed = eventOf(1, { voided: true, clientId: 'mine' });
    const pack = stored('match', { events: [removed] });
    for (const event of [{ eventOpId: 'mine' }, { eventId: 'event-1' }]) {
      const removal = op({ kind: 'void', ...event });
      const again = op(goal(2, { replaces: event }));
      expect(project(football, pack, [removal, again]).timeline).toEqual([]);
      // Its void was answered already: this phone's own, as far as it knows.
      expect(project(football, pack, [again]).timeline).toHaveLength(1);
      // Nobody had removed it.
      const there = stored('match', { events: [{ ...removed, voided: false }] });
      expect(project(football, there, [removal, again]).timeline).toHaveLength(1);
      expect(project(football, there, [again]).timeline).toHaveLength(1);
      // Two corrections of one event leave one event.
      const twice = [
        removal,
        again,
        op({ kind: 'void', ...event }),
        op(goal(3, { replaces: event })),
      ];
      expect(project(football, there, twice).timeline).toHaveLength(1);
    }
  });

  it.each([2, 3])('nor do %d corrections of it in a row', (times) => {
    const event = (voided: boolean) => eventOf(1, { voided, clientId: 'mine' });
    const chain: ScoringOp[] = [];
    let replaces: { eventOpId: string } = { eventOpId: 'mine' };
    for (let i = 0; i < times; i++) {
      const again = op(goal(2 + i, { replaces }));
      chain.push(op({ kind: 'void', ...replaces }), again);
      replaces = { eventOpId: again.opId };
    }
    // Another phone's correction of it stays.
    const pack = stored('match', { events: [event(true), eventOf(2, { clientId: 'theirs' })] });
    const timeline = (pending: ScoringOp[], refused: ScoringOp[] = []) =>
      project(
        football,
        pack,
        pending,
        refused.map((o) => ({ op: o, error: 'scoring.eventRemoved' })),
      ).timeline.map((e) => e.opId);
    expect(timeline(chain)).toEqual(['theirs']);
    // In two batches: the server has refused what the first one had.
    for (let cut = 2; cut < chain.length; cut++) {
      const answered = chain.slice(0, cut).filter((o) => o.kind === 'event');
      expect(timeline(chain.slice(cut), answered)).toEqual(['theirs']);
    }
    // One that was refused for its own fault says nothing about the next.
    const wrong = chain.slice(0, 2).map((o) => ({ op: o, error: 'players.notFound' }));
    expect(project(football, pack, chain.slice(2), wrong).timeline).toHaveLength(2);
    // Nobody else had removed it.
    const there = stored('match', { events: [event(false)] });
    expect(project(football, there, chain).timeline.map((e) => e.opId)).toEqual([
      replaces.eventOpId,
    ]);
  });

  it('knows who is on the field', () => {
    const m = project(football, stored(), [
      op(goal(60, { type: 'substitution', secondaryPlayerId: 'h3' })),
    ]);
    expect(m.onField.home.filter((p) => p.on).map((p) => p.playerId)).toEqual(['h2', 'h3']);
  });

  it('what the server would reject has no effect, and nothing throws', () => {
    const pack = stored('match', {
      events: [eventOf(1)],
      homeScore: 1,
    });
    const nothing = project(football, pack, []);
    const odd: object[] = [
      { kind: 'void', eventId: 'nobody' },
      { kind: 'void', eventOpId: 'nobody' },
      { kind: 'void' },
      goal(1, { type: 'constructor' }),
      goal(1, { teamId: 'other' }),
      goal(1, { playerId: undefined }),
      goal(1, { type: 'substitution' }),
      goal(1, { period: 0 }),
      goal(1, { period: 13 }),
      goal(1, { period: 1.5 }),
      goal(1, { position: 'GS' }),
      goal(1, { clockMs: -1 }),
      goal(1, { clockMs: Number.NaN }),
      clock({ period: 0 }),
      clock({ period: 99 }),
      clock({ elapsedMs: -5 }),
      clock({ periodEnded: true }),
      { kind: 'lineup', teamId: 'other', entries: [] },
      { kind: 'lineup', teamId: 'home' },
      { kind: 'lineup', teamId: 'home', entries: [{ playerId: 'a1', starter: true }] },
      {
        kind: 'lineup',
        teamId: 'home',
        entries: [
          { playerId: 'h1', starter: true },
          { playerId: 'h1', starter: false },
        ],
      },
      ...[
        null,
        'h1',
        {},
        { playerId: 'h1' },
        { playerId: 'h 1', starter: true },
        { playerId: 'h1', starter: true, position: 'GS' },
        { playerId: 'h1', starter: true, shirtNumber: 1000 },
        { playerId: 'h1', starter: true, shirtNumber: 1.5 },
      ].map((entry) => ({ kind: 'lineup', teamId: 'home', entries: [entry] })),
      {
        kind: 'lineup',
        teamId: 'home',
        entries: Array.from({ length: 61 }, (_, i) => ({ playerId: `p${i}`, starter: false })),
      },
      { kind: 'void', eventId: 'event-1', eventOpId: newId() },
      goal(1, { playerId: 'h 1' }),
      { kind: 'signOff', role: 'REFEREE', name: 'Too early' },
      { kind: 'somethingNew' },
    ];
    for (const fields of odd) {
      expect(project(football, pack, [op(fields as NewOp)]), JSON.stringify(fields)).toEqual(
        nothing,
      );
    }
    for (const at of [undefined, null, Number.NaN, -1, 1.5, 8.64e15 + 1]) {
      for (const fields of [goal(), clock(), { kind: 'finish' }] as NewOp[]) {
        const undated = { ...fields, opId: newId(), at } as ScoringOp;
        expect(project(football, pack, [undated]), `${fields.kind} at ${at}`).toEqual(nothing);
      }
    }
    const noPosition = op(goal(1, { type: 'positionChange' }));
    expect(project(netball, pack, [noPosition])).toEqual(project(netball, pack, []));
  });

  it('a postponed or cancelled match that nobody scored here takes lineups only', () => {
    for (const status of ['POSTPONED', 'CANCELLED'] as const) {
      const m = project(football, stored('match', { status }), [
        op({ kind: 'lineup', teamId: 'away', entries: [] }),
      ]);
      expect(m).toMatchObject({ status, score: { home: 0, away: 0 }, timeline: [] });
      expect(m.lineups.away).toEqual([]);
      expect(m.problem).toBe('fixtures.notPlayable');
    }
  });

  it('what is held for a match that was called off shows as it will be once reinstated', () => {
    for (const status of ['POSTPONED', 'CANCELLED', 'ABANDONED'] as const) {
      const pack = stored('match', { status });
      const live = project(football, pack, [op(clock()), op(goal())]);
      expect(live).toMatchObject({ status: 'LIVE', score: { home: 1, away: 0 }, problem: null });
      expect(live.clock.running).toBe(true);
      const over = project(football, pack, [op(clock()), op(goal()), op({ kind: 'finish' })]);
      expect(over).toMatchObject({ status: 'COMPLETED', official: { home: 1, away: 0 } });
    }
  });

  it('an abandoned match with only actions to send stays abandoned', () => {
    const m = project(football, stored('match', { status: 'ABANDONED' }), [op(goal())]);
    expect(m).toMatchObject({ status: 'ABANDONED', score: { home: 1, away: 0 } });
    expect(m.problem).toBe('scoring.finished');
  });
});

describe('project: the finish', () => {
  const finish = op({ kind: 'finish' });
  const signed00 = { kind: 'signOff', homeScore: 0, awayScore: 0 } as const;

  it('a level basketball match gives problem results.drawNotAllowed instead of a finish', () => {
    const m = project(basketball, stored('match', {}, { sport: 'basketball' }), [finish]);
    expect(m).toMatchObject({
      status: 'LIVE',
      summary: null,
      problem: 'results.drawNotAllowed',
    });
  });

  it("gives the engine's reason when the events do not add up", () => {
    const m = project(football, stored(), [op(goal(1, { playerId: 'h9' })), finish]);
    expect(m).toMatchObject({ status: 'LIVE', problem: 'results.playerNotInLineup' });
    // The scorer still sees the goal.
    expect(m.score.home).toBe(1);
  });

  it('a finished match shows COMPLETED with its summary, before it is sent', () => {
    const m = project(football, stored(), [op(goal()), finish]);
    expect(m).toMatchObject({ status: 'COMPLETED', problem: null });
    expect(m.summary?.home).toEqual({ score: 1 });
  });

  it('extra time without any event counts as played', () => {
    const extra = op(clock({ period: 4, running: false, periodEnded: true }));
    const { summary } = project(football, stored(), [extra, finish]);
    expect(summary?.players.find((p) => p.playerId === 'h1')?.minutesPlayed).toBe(120);
  });

  it('sign-offs are kept until the next change of the match', () => {
    const signed = op({ ...signed00, role: 'REFEREE', name: ' R One ' });
    const captain = op({ ...signed00, role: 'HOME_CAPTAIN', name: 'C One' });
    const again = op({ ...signed00, role: 'REFEREE', name: 'R Two' });
    const names = (...ops: ScoringOp[]) =>
      project(football, stored(), [finish, ...ops]).signOffs.map((s) => s.name);
    expect(names(signed, captain)).toEqual(['C One', 'R One']);
    expect(names(signed, captain, again)).toEqual(['C One', 'R Two']);
    expect(names(signed, op(goal()))).toEqual([]);
    expect(names(signed, op({ kind: 'lineup', teamId: 'away', entries: [] }))).toEqual([]);
    // Shown in the server's time: the phone's may be hours off.
    expect(project(football, stored(), [finish, signed]).signOffs[0]?.signedAt).toBe(
      iso(SERVER_NOW),
    );
  });

  it('a sign-off that the server would refuse is not shown', () => {
    const odd = [
      { role: 'REFEREE', name: '  ' },
      { role: 'REFEREE', name: 'x'.repeat(121) },
      { role: 'REFEREE' },
      { role: 'COACH', name: 'C One' },
      { role: 'REFEREE', name: 'R\u0000One' },
      { role: 'REFEREE', name: 'R\u0085One' },
      { role: 'REFEREE', name: 'R\ud800One' },
      { role: 'REFEREE', name: 'R One', at: undefined },
      { role: 'REFEREE', name: 'R One', at: Number.NaN },
      { role: 'REFEREE', name: 'R One', homeScore: 1 },
      { role: 'REFEREE', name: 'R One', awayScore: undefined },
    ];
    // A whole emoji is fine.
    const fine = op({ ...signed00, role: 'REFEREE', name: 'R \u{1f600}' });
    expect(project(football, stored(), [finish, fine]).signOffs).toHaveLength(1);
    for (const fields of odd) {
      const signed = { ...op(signed00 as NewOp), ...fields } as ScoringOp;
      expect(project(football, stored(), [finish, signed]).signOffs).toEqual([]);
    }
  });

  it('a typed result is shown as typed, and a finish does not replace it', () => {
    const official = { home: 5, away: 4 };
    const pack = stored('match', {
      status: 'COMPLETED',
      resultSource: 'MANUAL',
      homeScore: 1,
      officialScore: official,
      events: [eventOf(1)],
    });
    for (const pending of [[], [op(goal()), finish]]) {
      expect(project(football, pack, pending)).toMatchObject({
        status: 'COMPLETED',
        score: official,
        official,
        summary: null,
        problem: 'scoring.resultEntered',
      });
    }
  });

  it('the official score follows a finish, not what is logged after it', () => {
    expect(project(football, stored(), [op(goal())]).official).toBeNull();
    const late = project(football, stored(), [op(goal()), finish, op(goal(2))]);
    expect(late).toMatchObject({ score: { home: 2 }, official: { home: 1, away: 0 } });
    // And only the official one can be signed.
    const sign = (homeScore: number) =>
      project(football, stored(), [
        op(goal()),
        finish,
        op(goal(2)),
        op({ ...signed00, homeScore, role: 'REFEREE', name: 'R One' }),
      ]).signOffs;
    expect(sign(1)).toHaveLength(1);
    expect(sign(2)).toEqual([]);
  });
});

it('a name to sign with is what the server takes', () => {
  for (const name of ['Tariro', ' Rudo Moyo ', 'x'.repeat(120)])
    expect(isSignOffName(name)).toBe(true);
  for (const name of ['', '   ', 'x'.repeat(121), 'A\u0007B'])
    expect(isSignOffName(name)).toBe(false);
});
