import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import type { EventOrigin } from '@ss/jobs';
import {
  MatchError,
  periodWindow,
  type SportDefinition,
  type SportRegistry,
} from '@ss/sport-engine';
import { markIfAgeGroup } from '../club/age-group';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture, PLAYER_NOT_FOUND } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { teamAccessOf } from '../orgs/team-access';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import {
  assertPlayable,
  EVENT_NOT_FOUND,
  sportDefinitionOfDivision,
  TEAM_NOT_IN_FIXTURE,
} from './common';
import type { LogEventDto } from './dto';
import { settleFlagsAbout } from './flags';
import { MatchStateService } from './match-state.service';
import { ResultRenewalService } from './result-renewal.service';
import { assertNotSettled, recordChanged } from './verification';

export interface EventView {
  id: string;
  fixtureId: string;
  seq: number;
  type: string;
  teamId: string;
  playerId: string | null;
  secondaryPlayerId: string | null;
  clockMs: number;
  period: number | null;
  position: string | null;
  /** The scoring phone's id for the event; null when it was logged on the web. */
  clientId: string | null;
  voided: boolean;
  voidedAt: Date | null;
  createdAt: Date;
}

type EventRow = Prisma.MatchEventGetPayload<object>;

export function toEventView(e: EventRow): EventView {
  return {
    id: e.id,
    fixtureId: e.fixtureId,
    seq: e.seq,
    type: e.type,
    teamId: e.teamId,
    playerId: e.playerId,
    secondaryPlayerId: e.secondaryPlayerId,
    clockMs: e.clockMs,
    period: e.period,
    position: e.position,
    clientId: e.clientId,
    voided: e.voidedAt !== null,
    voidedAt: e.voidedAt,
    createdAt: e.createdAt,
  };
}

/** More periods of extra time than any match has. */
const MAX_EXTRA_PERIODS = 10;

/** An event to log; only a scoring phone gives it an id of its own, and an origin. */
export type LogEventInput = LogEventDto & {
  clientId?: string | null;
  /** Without a seq it is the event's own: it corrects no other. */
  origin?: Pick<EventOrigin, 'at'> & Partial<EventOrigin>;
};

/** 400 when the sport has no such period. */
export function checkPeriod(sport: SportDefinition, period: number): void {
  if (period > sport.periods.count + MAX_EXTRA_PERIODS) throw invalid('results.invalidPeriod');
  try {
    periodWindow(sport, period);
  } catch (err) {
    if (err instanceof MatchError) throw invalid(err.key);
    throw err;
  }
}

/** `data` of an event whose void is by `deviceId`. What else it holds stays. */
function dataVoidedBy({ data }: Pick<EventRow, 'data'>, deviceId: string | null) {
  const rest = { ...(data as Prisma.JsonObject | null) };
  delete rest.voidedBy;
  return (deviceId === null ? rest : { ...rest, voidedBy: deviceId }) as Prisma.InputJsonObject;
}

/** The phone whose last void it was that voided the event; null when it was another's. */
function voidedBy({ data }: Pick<EventRow, 'data'>): string | null {
  const by = (data as { voidedBy?: unknown } | null)?.voidedBy;
  return typeof by === 'string' ? by : null;
}

/**
 * Whether a phone may log an event again, corrected: only when its own void removed it. What
 * someone else removed in the meantime must not come back.
 */
export const mayReplace = (event: Pick<EventRow, 'data'>, deviceId: string): boolean =>
  voidedBy(event) === deviceId;

@Injectable()
export class EventsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly states: MatchStateService,
    private readonly live: LivePublisher,
    private readonly renewal: ResultRenewalService,
  ) {}

  /** Every event of the fixture, voided ones included, in seq order. */
  async list(ctx: ClubCtx, fixtureId: string): Promise<EventView[]> {
    if (!isId(fixtureId)) throw notFound(FIXTURE_NOT_FOUND);
    const fixture = await ctx.db.fixture.findUnique({
      where: { id: fixtureId },
      select: { id: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    const rows = await ctx.db.matchEvent.findMany({
      where: { fixtureId },
      orderBy: { seq: 'asc' },
    });
    return rows.map(toEventView);
  }

  async log(ctx: ClubCtx, fixtureId: string, dto: LogEventDto): Promise<EventView> {
    const event = await ctx.db.$transaction(async (tx) => {
      await this.assertOpen(tx, ctx, fixtureId);
      return this.logEventIn(tx, ctx, fixtureId, dto);
    });
    if (!(await this.renewal.renew(ctx, fixtureId))) this.live.changed(ctx.orgId, fixtureId);
    return event;
  }

  private async assertOpen(tx: TenantTx, ctx: ClubCtx, fixtureId: string): Promise<void> {
    await lockFixture(tx, fixtureId);
    await assertNotSettled(tx, fixtureId, await teamAccessOf(tx, ctx.userId, ctx.roles));
  }

  /**
   * Logs an event with the next seq, inside the caller's transaction. The fixture
   * row lock serialises concurrent posts, so seq values are distinct and
   * consecutive. A SCHEDULED fixture goes LIVE.
   */
  async logEventIn(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    input: LogEventInput,
  ): Promise<EventView> {
    await lockFixture(tx, fixtureId);
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { status: true, divisionId: true, homeTeamId: true, awayTeamId: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    assertPlayable(fixture.status);
    const sport = await sportDefinitionOfDivision(tx, this.registry, fixture.divisionId);

    // `find`, not a property lookup: "constructor" is just an unknown action.
    const action = sport.actions.find((a) => a.key === input.type);
    if (!action) throw invalid('results.unknownAction');
    if (input.teamId !== fixture.homeTeamId && input.teamId !== fixture.awayTeamId) {
      throw invalid(TEAM_NOT_IN_FIXTURE);
    }
    const needsSecondary = action.substitution === true;
    if (
      ((action.requiresPlayer || needsSecondary) && !input.playerId) ||
      (needsSecondary && !input.secondaryPlayerId)
    ) {
      throw invalid('results.playerRequired');
    }
    // null (like absent) means "none".
    if (input.period != null) checkPeriod(sport, input.period);
    if (input.position != null && !sport.positions.some((p) => p.key === input.position)) {
      throw invalid('players.invalidPosition');
    }
    if (action.setsPosition && input.position == null) throw invalid('results.positionRequired');
    const playerIds = [input.playerId, input.secondaryPlayerId].filter(
      (id): id is string => typeof id === 'string',
    );
    if (!playerIds.every(isId)) throw notFound(PLAYER_NOT_FOUND);
    const distinct = [...new Set(playerIds)];
    const found = await tx.player.count({ where: { id: { in: distinct } } });
    if (found !== distinct.length) throw notFound(PLAYER_NOT_FOUND);

    await markIfAgeGroup(tx, input.teamId, distinct);
    const last = await tx.matchEvent.aggregate({ where: { fixtureId }, _max: { seq: true } });
    const seq = (last._max.seq ?? 0) + 1;
    let created: EventRow;
    try {
      created = await tx.matchEvent.create({
        data: {
          organisationId: ctx.orgId,
          fixtureId,
          seq,
          clientId: input.clientId ?? null,
          type: action.key,
          teamId: input.teamId,
          playerId: input.playerId ?? null,
          secondaryPlayerId: input.secondaryPlayerId ?? null,
          clockMs: input.clockMs,
          period: input.period ?? null,
          position: input.position ?? null,
          createdById: ctx.userId,
          data: input.origin ? { origin: { seq, ...input.origin } } : {},
        },
      });
    } catch (err) {
      // A player deleted since they were counted.
      if (prismaCode(err) === 'P2003') throw notFound(PLAYER_NOT_FOUND);
      throw err;
    }
    if (fixture.status === 'SCHEDULED') {
      await tx.fixture.update({ where: { id: fixtureId }, data: { status: 'LIVE' } });
    }
    await recordChanged(tx, fixtureId);
    await this.states.touchState(tx, ctx, fixtureId);
    await audit(tx, ctx, 'event.create', 'MatchEvent', created.id, {
      fixtureId,
      seq: created.seq,
      type: created.type,
    });
    return toEventView(created);
  }

  /** Marks an event voided. Idempotent: the first voidedAt is kept and only the first call is audited. */
  async void(ctx: ClubCtx, fixtureId: string, eventId: string): Promise<EventView> {
    const event = await ctx.db.$transaction(async (tx) => {
      await this.assertOpen(tx, ctx, fixtureId);
      return this.voidEventIn(tx, ctx, fixtureId, eventId);
    });
    if (!(await this.renewal.renew(ctx, fixtureId))) this.live.changed(ctx.orgId, fixtureId);
    return event;
  }

  /**
   * `void` inside the caller's transaction. `deviceId`: the scoring phone that asks for it,
   * which may then log the event again: see `mayReplace`.
   */
  async voidEventIn(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    eventId: string,
    deviceId: string | null = null,
  ): Promise<EventView> {
    await lockFixture(tx, fixtureId);
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { status: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    assertPlayable(fixture.status);
    if (!isId(eventId)) throw notFound(EVENT_NOT_FOUND);
    const event = await tx.matchEvent.findFirst({ where: { id: eventId, fixtureId } });
    if (!event) throw notFound(EVENT_NOT_FOUND);
    if (event.voidedAt !== null) {
      // A second correction of the same event must not log it a second time.
      if (deviceId !== null && voidedBy(event) === deviceId) {
        await tx.matchEvent.update({
          where: { id: eventId },
          data: { data: dataVoidedBy(event, null) },
        });
      }
      return toEventView(event);
    }
    const voided = await tx.matchEvent.update({
      where: { id: eventId },
      data: { voidedAt: new Date(), data: dataVoidedBy(event, deviceId) },
    });
    await settleFlagsAbout(tx, ctx, eventId);
    await recordChanged(tx, fixtureId);
    await this.states.touchState(tx, ctx, fixtureId);
    await audit(tx, ctx, 'event.void', 'MatchEvent', eventId, { fixtureId, seq: event.seq });
    return toEventView(voided);
  }
}
