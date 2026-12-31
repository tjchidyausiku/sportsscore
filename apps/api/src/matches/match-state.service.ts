import { Inject, Injectable } from '@nestjs/common';
import { liveScore, type SportDefinition, type SportRegistry } from '@ss/sport-engine';
import { notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, sportOfDivision } from '../competitions/common';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { toEventInput } from './common';

/** A clock that nothing has updated for this long counts as stopped. */
export const MAX_CLOCK_RUN_MS = 3 * 60 * 60 * 1000;

export interface Score {
  home: number;
  away: number;
}

@Injectable()
export class MatchStateService {
  constructor(@Inject(SPORT_REGISTRY) private readonly registry: SportRegistry) {}

  /** The score that the unvoided events make; 404 when the fixture is missing. Only reads. */
  async liveScoreOf(tx: TenantTx, fixtureId: string): Promise<Score> {
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { divisionId: true, homeTeamId: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    const sport = await sportOfDivision(tx, fixture.divisionId);
    const scoreOf = await this.liveScoresOf(tx, [
      { id: fixtureId, homeTeamId: fixture.homeTeamId, sport },
    ]);
    return scoreOf(fixtureId);
  }

  /** `liveScoreOf` for many fixtures, with one query. `sport` is the sport's key. */
  async liveScoresOf(
    tx: TenantTx,
    fixtures: readonly { id: string; homeTeamId: string; sport: string }[],
  ): Promise<(fixtureId: string) => Score> {
    const sports = new Map(this.registry.list().map((s) => [s.key, s]));
    // A sport that is no longer registered has no score, but its fixtures can still be moved.
    const known = fixtures.filter((f) => sports.has(f.sport));
    const events =
      known.length === 0
        ? []
        : await tx.matchEvent.findMany({
            where: { fixtureId: { in: known.map((f) => f.id) }, voidedAt: null },
          });
    const eventsOf = new Map<string, typeof events>(known.map((f) => [f.id, []]));
    for (const event of events) eventsOf.get(event.fixtureId)?.push(event);
    const scores = new Map<string, Score>();
    for (const { id, homeTeamId, sport } of known) {
      const own = (eventsOf.get(id) ?? []).map((e) => toEventInput(e, homeTeamId));
      scores.set(id, liveScore(sports.get(sport) as SportDefinition, own));
    }
    return (fixtureId) => scores.get(fixtureId) ?? { home: 0, away: 0 };
  }

  /**
   * Recalculates the live score from the events, raises the match's revision and
   * returns it; the first call creates the row. Call it after the writes, in their
   * transaction, while it holds the fixture's row lock.
   */
  async touchState(tx: TenantTx, ctx: ClubCtx, fixtureId: string): Promise<number> {
    const score = await this.liveScoreOf(tx, fixtureId);
    const data = { homeScore: score.home, awayScore: score.away };
    const { revision } = await tx.matchState.upsert({
      where: { fixtureId },
      create: { organisationId: ctx.orgId, fixtureId, ...data, revision: 1 },
      update: { ...data, revision: { increment: 1 } },
      select: { revision: true },
    });
    return revision;
  }

  /**
   * Stops the clock, keeping the time it ran, and releases the phone that runs
   * it. The sides keep theirs. Call it after `touchState`, which makes sure there is a row.
   * `stoppedAt` is for a stop that is reported late; one in the future counts as now.
   */
  async stopClock(tx: TenantTx, fixtureId: string, stoppedAt = new Date()): Promise<void> {
    const state = await tx.matchState.findUniqueOrThrow({
      where: { fixtureId },
      select: { running: true, elapsedMs: true, anchorAt: true },
    });
    const stop = new Date(Math.min(stoppedAt.getTime(), Date.now()));
    const ran = state.running
      ? Math.min(Math.max(0, stop.getTime() - state.anchorAt.getTime()), MAX_CLOCK_RUN_MS)
      : 0;
    await tx.matchState.update({
      where: { fixtureId },
      data: {
        running: false,
        elapsedMs: state.elapsedMs + ran,
        anchorAt: stop,
        deviceId: null,
        scorerUserId: null,
      },
    });
  }

  /** Nobody runs the clock of a match that is over. Its time stays as it is. */
  async releaseClock(tx: TenantTx, ctx: ClubCtx, fixtureId: string): Promise<void> {
    const { count } = await tx.matchState.updateMany({
      where: { fixtureId, deviceId: { not: null } },
      data: { deviceId: null, scorerUserId: null },
    });
    if (count > 0) await this.touchState(tx, ctx, fixtureId);
  }

  /**
   * The result is what it should be, or is gone: nothing is left to be made again. `same`: it has
   * the score that it had, so a change of it is still to be told. See `tellsCorrection`.
   */
  async settleResult(tx: TenantTx, fixtureId: string, { same = false } = {}): Promise<void> {
    await tx.matchState.update({
      where: { fixtureId },
      data: {
        ...{ resultStale: false, resultProblem: null },
        ...(same ? {} : { tellCorrection: false }),
      },
    });
  }

  /**
   * The match goes on, so no team has entered everything any more. With `since`, only what was
   * said before that: a phone may report late that a period began.
   */
  async goesOn(tx: TenantTx, fixtureId: string, since?: Date): Promise<void> {
    await tx.matchSeat.updateMany({
      where: { fixtureId, ...(since ? { doneAt: { lt: since } } : {}) },
      data: { doneAt: null },
    });
  }

  /** Puts the match back to not started, unless it has events that give its time a meaning. */
  async resetClockIfNoEvents(tx: TenantTx, fixtureId: string): Promise<void> {
    const events = await tx.matchEvent.count({ where: { fixtureId, voidedAt: null } });
    if (events > 0) return;
    await tx.matchState.update({
      where: { fixtureId },
      data: { period: 0, periodEnded: false, elapsedMs: 0 },
    });
  }
}

/** The entries have changed since the result was made from them, and it may be made again. */
export async function isStale(tx: TenantTx, fixtureId: string): Promise<boolean> {
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { resultStale: true, resultProblem: true },
  });
  // With a problem, only a change of the entries can help.
  return state !== null && state.resultStale && state.resultProblem === null;
}
