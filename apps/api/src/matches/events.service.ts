import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import type { SportRegistry } from '@ss/sport-engine';
import { markIfAgeGroup } from '../club/age-group';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture, PLAYER_NOT_FOUND } from '../competitions/common';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import {
  assertPlayable,
  divisionOfFixture,
  EVENT_NOT_FOUND,
  sportDefinitionOfDivision,
  TEAM_NOT_IN_FIXTURE,
} from './common';
import type { LogEventDto } from './dto';

export interface EventView {
  id: string;
  fixtureId: string;
  seq: number;
  type: string;
  teamId: string;
  playerId: string | null;
  secondaryPlayerId: string | null;
  clockMs: number;
  voided: boolean;
  voidedAt: Date | null;
  createdAt: Date;
}

type EventRow = Prisma.MatchEventGetPayload<object>;

function toView(e: EventRow): EventView {
  return {
    id: e.id,
    fixtureId: e.fixtureId,
    seq: e.seq,
    type: e.type,
    teamId: e.teamId,
    playerId: e.playerId,
    secondaryPlayerId: e.secondaryPlayerId,
    clockMs: e.clockMs,
    voided: e.voidedAt !== null,
    voidedAt: e.voidedAt,
    createdAt: e.createdAt,
  };
}

@Injectable()
export class EventsService {
  constructor(@Inject(SPORT_REGISTRY) private readonly registry: SportRegistry) {}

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
    return rows.map(toView);
  }

  /**
   * Logs an event with the next seq. The fixture row lock serialises concurrent
   * posts, so seq values are distinct and consecutive. A SCHEDULED fixture goes LIVE.
   */
  async log(ctx: ClubCtx, fixtureId: string, dto: LogEventDto): Promise<EventView> {
    const divisionId = await divisionOfFixture(ctx.db, fixtureId);
    const sport = await sportDefinitionOfDivision(ctx.db, this.registry, divisionId);
    try {
      return await ctx.db.$transaction(async (tx) => {
        await lockFixture(tx, fixtureId);
        const fixture = await tx.fixture.findUnique({
          where: { id: fixtureId },
          select: { status: true, homeTeamId: true, awayTeamId: true },
        });
        if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
        assertPlayable(fixture.status);

        // `find`, not a property lookup: "constructor" is just an unknown action.
        const action = sport.actions.find((a) => a.key === dto.type);
        if (!action) throw invalid('results.unknownAction');
        if (dto.teamId !== fixture.homeTeamId && dto.teamId !== fixture.awayTeamId) {
          throw invalid(TEAM_NOT_IN_FIXTURE);
        }
        const needsSecondary = action.substitution === true;
        if (
          ((action.requiresPlayer || needsSecondary) && !dto.playerId) ||
          (needsSecondary && !dto.secondaryPlayerId)
        ) {
          throw invalid('results.playerRequired');
        }
        // null (like absent) means "none".
        const playerIds = [dto.playerId, dto.secondaryPlayerId].filter(
          (id): id is string => typeof id === 'string',
        );
        if (!playerIds.every(isId)) throw notFound(PLAYER_NOT_FOUND);
        const distinct = [...new Set(playerIds)];
        const found = await tx.player.count({ where: { id: { in: distinct } } });
        if (found !== distinct.length) throw notFound(PLAYER_NOT_FOUND);

        await markIfAgeGroup(tx, dto.teamId, distinct);
        const last = await tx.matchEvent.aggregate({
          where: { fixtureId },
          _max: { seq: true },
        });
        const created = await tx.matchEvent.create({
          data: {
            organisationId: ctx.orgId,
            fixtureId,
            seq: (last._max.seq ?? 0) + 1,
            type: action.key,
            teamId: dto.teamId,
            playerId: dto.playerId ?? null,
            secondaryPlayerId: dto.secondaryPlayerId ?? null,
            clockMs: dto.clockMs,
            createdById: ctx.userId,
          },
        });
        if (fixture.status === 'SCHEDULED') {
          await tx.fixture.update({ where: { id: fixtureId }, data: { status: 'LIVE' } });
        }
        await audit(tx, ctx, 'event.create', 'MatchEvent', created.id, {
          fixtureId,
          seq: created.seq,
          type: created.type,
        });
        return toView(created);
      });
    } catch (err) {
      if (prismaCode(err) === 'P2003') throw notFound(PLAYER_NOT_FOUND);
      throw err;
    }
  }

  /** Marks an event voided. Idempotent: the first voidedAt is kept and only the first call is audited. */
  async void(ctx: ClubCtx, fixtureId: string, eventId: string): Promise<EventView> {
    if (!isId(fixtureId)) throw notFound(FIXTURE_NOT_FOUND);
    return ctx.db.$transaction(async (tx: TenantTx) => {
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
      if (event.voidedAt !== null) return toView(event);
      const voided = await tx.matchEvent.update({
        where: { id: eventId },
        data: { voidedAt: new Date() },
      });
      await audit(tx, ctx, 'event.void', 'MatchEvent', eventId, { fixtureId, seq: event.seq });
      return toView(voided);
    });
  }
}
