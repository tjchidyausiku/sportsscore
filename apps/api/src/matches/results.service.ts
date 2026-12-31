import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@ss/db';
import type { NotifyJob } from '@ss/jobs';
import {
  sideResultSchema,
  type SideResult,
  type SportDefinition,
  type SportRegistry,
} from '@ss/sport-engine';
import { z } from 'zod';
import { audit, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockDivision, lockFixture } from '../competitions/common';
import { readFixtureView, type FixtureView } from '../competitions/fixtures.service';
import { LivePublisher } from '../live/live-publisher.service';
import { correctedNews } from '../scoring/news';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { assertPlayable, divisionOfFixture, sportDefinitionOfDivision } from './common';
import { assertExpected, type ExpectedMatch } from './expected';
import { isStale, MatchStateService } from './match-state.service';
import {
  checkSides,
  INVALID,
  resultOfEntries,
  type EntriesResult,
  type Sides,
} from './result-of-entries';
import { bumpDivisions, enqueueBumped, type BumpedDivision } from './results-version';
import { StandingsQueueService } from './standings-queue.service';
import { clearSignOffs, keepSetting, refreshVerification, tellsCorrection } from './verification';

const NOT_ENTERED = 'results.notEntered';

const bodySchema = z.object({ home: z.unknown(), away: z.unknown() }).strict();

/** Integers 0..99999 for the sport's own fields only; anything else is 400 results.invalid. */
function parseSides(def: SportDefinition, body: unknown): Sides {
  const parsedBody = bodySchema.safeParse(body);
  if (!parsedBody.success) throw invalid(INVALID);
  const schema = sideResultSchema(def);
  const home = schema.safeParse(parsedBody.data.home);
  const away = schema.safeParse(parsedBody.data.away);
  if (!home.success || !away.success) throw invalid(INVALID);
  return checkSides(def, { home: home.data, away: away.data });
}

const json = (side: SideResult): Prisma.InputJsonObject => ({ ...side });

/** Both sides of a stored result as audit data; null when no result is entered. */
function storedSides(
  home: Prisma.JsonValue,
  away: Prisma.JsonValue,
): Prisma.InputJsonObject | null {
  if (home === null || away === null) return null;
  return { home: home as Prisma.InputJsonObject, away: away as Prisma.InputJsonObject };
}

const newSides = (sides: Sides): Prisma.InputJsonObject => ({
  home: json(sides.home),
  away: json(sides.away),
});

/** What making a result from the entries needs of the fixture. */
const FROM_ENTRIES = {
  id: true,
  status: true,
  divisionId: true,
  homeTeamId: true,
  awayTeamId: true,
  homeResult: true,
  awayResult: true,
  resultSource: true,
} as const satisfies Prisma.FixtureSelect;
type FixtureOf = Prisma.FixtureGetPayload<{ select: typeof FROM_ENTRIES }>;

/** Whether the result that is stored has the score of the one that the entries make. */
function hasScoreOf(
  { homeResult, awayResult }: Pick<FixtureOf, 'homeResult' | 'awayResult'>,
  { sides }: EntriesResult,
): boolean {
  const scoreOf = (side: unknown) => (side as { score?: number } | null)?.score;
  return scoreOf(homeResult) === sides.home.score && scoreOf(awayResult) === sides.away.score;
}

@Injectable()
export class ResultsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly queue: StandingsQueueService,
    private readonly states: MatchStateService,
    private readonly live: LivePublisher,
  ) {}

  /** Enters the final score by hand (replacing any earlier result and the player stats). */
  async set(
    ctx: ClubCtx,
    fixtureId: string,
    body: unknown,
    expected: ExpectedMatch = {},
  ): Promise<FixtureView> {
    const divisionId = await divisionOfFixture(ctx.db, fixtureId);
    const sport = await sportDefinitionOfDivision(ctx.db, this.registry, divisionId);
    const sides = parseSides(sport, body);
    return this.commit(ctx, fixtureId, divisionId, expected, async (tx, version, previous) => {
      await tx.playerMatchStat.deleteMany({ where: { fixtureId } });
      await tx.fixture.update({
        where: { id: fixtureId },
        data: {
          status: 'COMPLETED',
          homeResult: json(sides.home),
          awayResult: json(sides.away),
          resultSource: 'MANUAL',
          resultEnteredAt: new Date(),
        },
      });
      await clearSignOffs(tx, fixtureId);
      await keepSetting(tx, fixtureId);
      await this.states.touchState(tx, ctx, fixtureId);
      await this.states.settleResult(tx, fixtureId);
      await this.states.stopClock(tx, fixtureId);
      await refreshVerification(tx, fixtureId);
      await audit(tx, ctx, 'result.set', 'Fixture', fixtureId, {
        source: 'MANUAL',
        version,
        previous: storedSides(previous.homeResult, previous.awayResult),
        next: newSides(sides),
      });
    });
  }

  /** Reduces the lineups and the non-voided events into the result and player stats. */
  async fromEvents(
    ctx: ClubCtx,
    fixtureId: string,
    expected: ExpectedMatch = {},
  ): Promise<FixtureView> {
    const divisionId = await divisionOfFixture(ctx.db, fixtureId);
    return this.commit(ctx, fixtureId, divisionId, expected, (tx, version) =>
      this.finishIn(tx, ctx, fixtureId, version),
    );
  }

  /**
   * `fromEvents` inside the caller's transaction, which must have raised the
   * division's version (`bumpDivisions`, before any fixture lock) and must queue
   * the standings job after it commits.
   * `finishedAt` is when the match clock stopped, if that was not now.
   */
  async finishIn(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    version: number,
    finishedAt?: Date,
  ): Promise<void> {
    await lockFixture(tx, fixtureId);
    const fixture = await this.fixtureOf(tx, fixtureId);
    assertPlayable(fixture.status);
    const made = await this.make(tx, fixture);
    await this.store(tx, ctx, fixture, made, version, { resultEnteredAt: new Date() });
    await this.states.stopClock(tx, fixtureId, finishedAt);
  }

  /** Whether a match of two teams has the result that its entries make. */
  async isCurrent(tx: TenantTx, fixtureId: string): Promise<boolean> {
    const { status, resultSource } = await this.fixtureOf(tx, fixtureId);
    if (status !== 'COMPLETED' || resultSource !== 'EVENTS') return false;
    const state = await tx.matchState.findUnique({
      where: { fixtureId },
      select: { twoTeam: true, resultStale: true },
    });
    return state !== null && state.twoTeam && !state.resultStale;
  }

  /** Whether the entries, as they are now, still make the result that is stored. Only reads. */
  async isStillMade(tx: TenantTx, fixtureId: string): Promise<boolean> {
    const fixture = await this.fixtureOf(tx, fixtureId);
    try {
      const { sides } = await this.make(tx, fixture);
      return isDeepStrictEqual(
        { home: fixture.homeResult, away: fixture.awayResult },
        { home: { ...sides.home }, away: { ...sides.away } },
      );
    } catch (err) {
      if (err instanceof BadRequestException) return false;
      throw err;
    }
  }

  /**
   * Makes a stale result again from the entries as they are now, inside the caller's
   * transaction: see `ResultRenewalService`. Neither the clock nor the end of the match move.
   * Entries that make no result leave the old one, and `resultProblem` says why. Null when
   * there was nothing to do; the caller has to queue the rest after the commit.
   */
  async renewIn(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
  ): Promise<{ bumped: BumpedDivision[]; news: NotifyJob[] } | null> {
    await lockDivision(tx, await divisionOfFixture(tx, fixtureId));
    await lockFixture(tx, fixtureId);
    if (!(await isStale(tx, fixtureId))) return null;
    const fixture = await this.fixtureOf(tx, fixtureId);
    let made: EntriesResult;
    try {
      made = await this.make(tx, fixture);
    } catch (err) {
      if (!(err instanceof BadRequestException)) throw err;
      const { message } = err.getResponse() as { message: string };
      await tx.matchState.update({ where: { fixtureId }, data: { resultProblem: message } });
      await this.states.touchState(tx, ctx, fixtureId);
      return { bumped: [], news: [] };
    }
    const bumped = await bumpDivisions(tx, [fixture.divisionId]);
    // `store` may clear it.
    const tell = await tellsCorrection(tx, fixtureId);
    await this.store(tx, ctx, fixture, made, (bumped[0] as BumpedDivision).version, {});
    const match = { organisationId: ctx.orgId, fixtureId };
    return {
      bumped,
      news: tell && !hasScoreOf(fixture, made) ? await correctedNews(tx, match) : [],
    };
  }

  private async fixtureOf(tx: TenantTx, fixtureId: string): Promise<FixtureOf> {
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: FROM_ENTRIES,
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    return fixture;
  }

  private async make(tx: TenantTx, fixture: FixtureOf): Promise<EntriesResult> {
    const sport = await sportDefinitionOfDivision(tx, this.registry, fixture.divisionId);
    return resultOfEntries(tx, sport, fixture);
  }

  /** Writes a result that the entries make. */
  private async store(
    tx: TenantTx,
    ctx: ClubCtx,
    fixture: FixtureOf,
    made: EntriesResult,
    version: number,
    entered: { resultEnteredAt?: Date },
  ): Promise<void> {
    const { id: fixtureId, homeResult, awayResult } = fixture;
    const { sides, stats, events } = made;
    await tx.playerMatchStat.deleteMany({ where: { fixtureId } });
    if (stats.length > 0) {
      await tx.playerMatchStat.createMany({
        data: stats.map((stat) => ({ ...stat, organisationId: ctx.orgId })),
      });
    }
    await tx.fixture.update({
      where: { id: fixtureId },
      data: {
        status: 'COMPLETED',
        homeResult: json(sides.home),
        awayResult: json(sides.away),
        resultSource: 'EVENTS',
        ...entered,
      },
    });
    await clearSignOffs(tx, fixtureId);
    await keepSetting(tx, fixtureId);
    await this.states.touchState(tx, ctx, fixtureId);
    await this.states.settleResult(tx, fixtureId, { same: hasScoreOf(fixture, made) });
    await refreshVerification(tx, fixtureId);
    await audit(tx, ctx, 'result.fromEvents', 'Fixture', fixtureId, {
      source: 'EVENTS',
      version,
      events,
      previous: storedSides(homeResult, awayResult),
      next: newSides(sides),
    });
  }

  /** Removes the result and the player stats; events and lineups stay. */
  async clear(ctx: ClubCtx, fixtureId: string, expected: ExpectedMatch = {}): Promise<FixtureView> {
    const divisionId = await divisionOfFixture(ctx.db, fixtureId);
    return this.commit(
      ctx,
      fixtureId,
      divisionId,
      expected,
      async (tx, version, previous) => {
        if (previous.homeResult === null || previous.awayResult === null) {
          throw new ConflictException({ message: NOT_ENTERED });
        }
        await tx.playerMatchStat.deleteMany({ where: { fixtureId } });
        await tx.fixture.update({
          where: { id: fixtureId },
          data: {
            status: 'SCHEDULED',
            homeResult: Prisma.DbNull,
            awayResult: Prisma.DbNull,
            resultSource: null,
            resultEnteredAt: null,
            refereeMustSign: null,
          },
        });
        await clearSignOffs(tx, fixtureId);
        // The match goes on, so nobody has entered everything.
        await tx.matchSeat.updateMany({ where: { fixtureId }, data: { doneAt: null } });
        await this.states.touchState(tx, ctx, fixtureId);
        await this.states.settleResult(tx, fixtureId);
        await this.states.stopClock(tx, fixtureId);
        await this.states.resetClockIfNoEvents(tx, fixtureId);
        await refreshVerification(tx, fixtureId);
        await audit(tx, ctx, 'result.clear', 'Fixture', fixtureId, {
          version,
          previous: storedSides(previous.homeResult, previous.awayResult),
          next: null,
        });
      },
      false,
    );
  }

  /**
   * One transaction per result change, in the one lock order: the division (its
   * version is raised, which locks the row), then the fixture row, then writes.
   * The job is queued, and the match announced, after the commit.
   */
  private async commit(
    ctx: ClubCtx,
    fixtureId: string,
    divisionId: string,
    expected: ExpectedMatch,
    work: (
      tx: TenantTx,
      version: number,
      previous: { homeResult: Prisma.JsonValue; awayResult: Prisma.JsonValue },
    ) => Promise<void>,
    playableOnly = true,
  ): Promise<FixtureView> {
    const outcome = await ctx.db.$transaction(async (tx) => {
      const bumped = await bumpDivisions(tx, [divisionId]);
      await lockFixture(tx, fixtureId);
      await assertExpected(tx, fixtureId, expected);
      const fixture = await tx.fixture.findUnique({
        where: { id: fixtureId },
        select: { status: true, homeResult: true, awayResult: true },
      });
      if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
      if (playableOnly) assertPlayable(fixture.status);
      await work(tx, (bumped[0] as BumpedDivision).version, fixture);
      return { bumped, view: await readFixtureView(tx, fixtureId) };
    });
    this.live.changed(ctx.orgId, fixtureId);
    await enqueueBumped(this.queue, ctx.orgId, outcome.bumped);
    return outcome.view;
  }
}
