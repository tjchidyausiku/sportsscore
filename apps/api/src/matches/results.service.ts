import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@ss/db';
import {
  MatchError,
  reduceMatch,
  sideResultSchema,
  type LineupInput,
  type SideResult,
  type SportDefinition,
  type SportRegistry,
} from '@ss/sport-engine';
import { z } from 'zod';
import { audit, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture } from '../competitions/common';
import { readFixtureView, type FixtureView } from '../competitions/fixtures.service';
import { LivePublisher } from '../live/live-publisher.service';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import {
  assertPlayable,
  divisionOfFixture,
  sportDefinitionOfDivision,
  toEventInput,
} from './common';
import { MAX_SIDE_VALUE } from './dto';
import { assertExpected, type ExpectedMatch } from './expected';
import { clearSignOffs, MatchStateService } from './match-state.service';
import { bumpDivisions, enqueueBumped, type BumpedDivision } from './results-version';
import { StandingsQueueService } from './standings-queue.service';

/** The ways a result can be wrong, as the API's error keys. */
const INVALID = 'results.invalid';
const DRAW = 'results.drawNotAllowed';
const NOT_ENTERED = 'results.notEntered';

type Sides = { home: SideResult; away: SideResult };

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

/** Range and draw rules shared by manual entry and from-events. */
function checkSides(def: SportDefinition, sides: Sides): Sides {
  for (const side of [sides.home, sides.away]) {
    if (Object.values(side).some((n) => !Number.isInteger(n) || n < 0 || n > MAX_SIDE_VALUE)) {
      throw invalid(INVALID);
    }
  }
  if (!def.allowsDraw && sides.home.score === sides.away.score) throw invalid(DRAW);
  return sides;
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
      await this.states.touchState(tx, ctx, fixtureId);
      await this.states.stopClock(tx, fixtureId);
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
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: {
        status: true,
        divisionId: true,
        homeTeamId: true,
        awayTeamId: true,
        homeResult: true,
        awayResult: true,
      },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    assertPlayable(fixture.status);
    const sport = await sportDefinitionOfDivision(tx, this.registry, fixture.divisionId);
    const state = await tx.matchState.findUnique({
      where: { fixtureId },
      select: { period: true },
    });
    const [lineupRows, eventRows] = await Promise.all([
      tx.lineupEntry.findMany({ where: { fixtureId } }),
      tx.matchEvent.findMany({ where: { fixtureId, voidedAt: null }, orderBy: { seq: 'asc' } }),
    ]);
    const lineups: { home: LineupInput[]; away: LineupInput[] } = { home: [], away: [] };
    for (const r of lineupRows) {
      lineups[r.teamId === fixture.homeTeamId ? 'home' : 'away'].push({
        playerId: r.playerId,
        starter: r.starter,
        ...(r.position === null ? {} : { position: r.position }),
      });
    }
    const events = eventRows.map((e) => toEventInput(e, fixture.homeTeamId));
    let summary: ReturnType<typeof reduceMatch>;
    try {
      summary = reduceMatch(sport, {
        lineups,
        events,
        ...(state && state.period > 0 ? { periodsPlayed: state.period } : {}),
      });
    } catch (err) {
      if (err instanceof MatchError) throw new BadRequestException({ message: err.key });
      throw err;
    }
    const sides = checkSides(sport, { home: summary.home, away: summary.away });
    await tx.playerMatchStat.deleteMany({ where: { fixtureId } });
    if (summary.players.length > 0) {
      await tx.playerMatchStat.createMany({
        data: summary.players.map((p): Prisma.PlayerMatchStatCreateManyInput => ({
          organisationId: ctx.orgId,
          fixtureId,
          playerId: p.playerId,
          teamId: p.side === 'home' ? fixture.homeTeamId : fixture.awayTeamId,
          position: p.position ?? null,
          minutesPlayed: p.minutesPlayed,
          stats: { ...p.stats },
        })),
      });
    }
    await tx.fixture.update({
      where: { id: fixtureId },
      data: {
        status: 'COMPLETED',
        homeResult: json(sides.home),
        awayResult: json(sides.away),
        resultSource: 'EVENTS',
        resultEnteredAt: new Date(),
      },
    });
    await clearSignOffs(tx, fixtureId);
    await this.states.touchState(tx, ctx, fixtureId);
    await this.states.stopClock(tx, fixtureId, finishedAt);
    await audit(tx, ctx, 'result.fromEvents', 'Fixture', fixtureId, {
      source: 'EVENTS',
      version,
      events: events.length,
      previous: storedSides(fixture.homeResult, fixture.awayResult),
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
          },
        });
        await clearSignOffs(tx, fixtureId);
        await this.states.touchState(tx, ctx, fixtureId);
        await this.states.stopClock(tx, fixtureId);
        await this.states.resetClockIfNoEvents(tx, fixtureId);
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
