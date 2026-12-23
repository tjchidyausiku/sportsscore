import type { ScoringOp } from '@ss/sdk';
import { basketball, football, netball, SPORTS } from '@ss/sports';
import type { SportDefinition } from '@ss/sport-engine';
import { describe, expect, it } from 'vitest';
import { clockAt, project, type LocalMatch, type NewOp, type StoredPack } from '../src';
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
  receivedAt: PHONE_NOW,
});
const op = (fields: NewOp, at = PHONE_NOW) => ({ ...fields, opId: newId(), at }) as ScoringOp;
const def = (sport: string) => SPORTS.list().find((s) => s.key === sport) as SportDefinition;

describe("the projection equals the server's state after syncing", () => {
  /** What the server says after `batch`, or before the first one, as the phone stores it. */
  const received = ({ pack, phoneAheadMs, batches }: Recording, batch: number): StoredPack => {
    const state = batches[batch]?.state ?? pack.state;
    const receivedAt = Date.parse(state.serverNow) + phoneAheadMs;
    return { ...pack, state, orgId: 'org', receivedAt };
  };

  /** The parts of a match that the server's state has too. */
  const comparable = (m: LocalMatch) => ({
    status: m.status,
    clock: m.clock,
    score: m.score,
    lineups: m.lineups,
    onField: m.onField,
    timeline: m.timeline.map(({ eventId: _, sent: __, ...rest }) => rest),
    summary: m.summary,
    problem: m.problem,
    signOffs: m.signOffs,
  });

  describe.each(['football', 'rugby', 'netball', 'basketball'])('%s', (sport) => {
    const recording = readRecording(sport);
    const { batches, phoneAheadMs, result } = recording;
    const sportDef = def(sport);

    it('from every point of the match to every later one', () => {
      for (let from = -1; from < batches.length; from++) {
        for (let to = from + 1; to < batches.length; to++) {
          const pending = batches.slice(from + 1, to + 1).flatMap((b) => b.ops);
          const projected = project(sportDef, received(recording, from), pending);
          const server = received(recording, to);
          const where = `${sport}: batch ${from} to ${to}`;
          expect(comparable(projected), where).toEqual(comparable(project(sportDef, server, [])));
          // And against the server's own words, not only our reading of them.
          const { state } = server;
          expect(projected.status, where).toBe(state.status);
          expect(projected.score, where).toEqual({ home: state.homeScore, away: state.awayScore });
          expect(projected.lineups, where).toEqual(state.lineups);
          expect(projected.signOffs, where).toEqual(state.signOffs);
          expect(projected.clock, where).toEqual({
            period: state.period,
            running: state.running,
            periodEnded: state.periodEnded,
            elapsedMs: state.elapsedMs,
            anchorAt: Date.parse(state.anchorAt) + phoneAheadMs,
          });
          expect(projected.timeline.map((e) => e.opId).sort(), where).toEqual(
            state.events
              .filter((e) => !e.voided)
              .map((e) => e.clientId)
              .sort(),
          );
        }
      }
    });

    it('operations that the server already answered change nothing when shown again', () => {
      const all = batches.flatMap((b) => b.ops);
      const last = received(recording, batches.length - 1);
      expect(comparable(project(sportDef, last, all))).toEqual(
        comparable(project(sportDef, last, [])),
      );
    });

    it('the summary is the official result', () => {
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
      { kind: 'lineup', teamId: 'home', entries: [{ playerId: 'h1', position: 'GS' }] },
      { kind: 'signOff', role: 'REFEREE', name: 'Too early' },
      { kind: 'somethingNew' },
    ];
    for (const fields of odd) {
      expect(project(football, pack, [op(fields as NewOp)]), JSON.stringify(fields)).toEqual(
        nothing,
      );
    }
    const noPosition = op(goal(1, { type: 'positionChange' }));
    expect(project(netball, pack, [noPosition])).toEqual(project(netball, pack, []));
  });

  it('a postponed or cancelled match takes lineups only', () => {
    for (const status of ['POSTPONED', 'CANCELLED'] as const) {
      const m = project(football, stored('match', { status }), [
        op(goal()),
        op(clock()),
        op({ kind: 'finish' }),
        op({ kind: 'lineup', teamId: 'away', entries: [] }),
      ]);
      expect(m).toMatchObject({ status, score: { home: 0, away: 0 }, timeline: [] });
      expect(m.clock.running).toBe(false);
      expect(m.lineups.away).toEqual([]);
      expect(m.problem).toBe('fixtures.notPlayable');
    }
  });
});

describe('project: the finish', () => {
  const finish = op({ kind: 'finish' });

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
    const signed = op({ kind: 'signOff', role: 'REFEREE', name: ' R One ' });
    const captain = op({ kind: 'signOff', role: 'HOME_CAPTAIN', name: 'C One' });
    const again = op({ kind: 'signOff', role: 'REFEREE', name: 'R Two' });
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
      { role: 'REFEREE', name: 'x'.repeat(81) },
      { role: 'REFEREE' },
      { role: 'COACH', name: 'C One' },
    ];
    for (const fields of odd) {
      const signed = op({ kind: 'signOff', ...fields } as NewOp);
      expect(project(football, stored(), [finish, signed]).signOffs).toEqual([]);
    }
  });

  it('a typed result is shown as typed, and a finish does not replace it', () => {
    const typed = { homeResult: { score: 5 }, awayResult: { score: 4 }, resultSource: 'MANUAL' };
    const pack = stored(
      'match',
      { status: 'COMPLETED', resultSource: 'MANUAL', homeScore: 1, events: [eventOf(1)] },
      typed,
    );
    for (const pending of [[], [op(goal()), finish]]) {
      const m = project(football, pack, pending);
      expect(m).toMatchObject({
        status: 'COMPLETED',
        score: { home: 5, away: 4 },
        summary: null,
        problem: 'scoring.resultEntered',
      });
    }
  });

  it('a finish does not complete an abandoned match', () => {
    const m = project(football, stored('match', { status: 'ABANDONED' }), [finish]);
    expect(m).toMatchObject({ status: 'ABANDONED', summary: null, problem: 'scoring.finished' });
  });
});
