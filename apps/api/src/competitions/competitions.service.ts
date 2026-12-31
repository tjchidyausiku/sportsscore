import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@ss/db';
import {
  BASE_VARIABLES,
  EquationError,
  tableConfigSchema,
  validateTableConfig,
  type SideResult,
  type SportRegistry,
  type TableConfig,
} from '@ss/sport-engine';
import { markIfAgeGroup } from '../club/age-group';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { toTeamView, type TeamView } from '../club/teams.service';
import { bumpDivisions, enqueueBumped, type BumpedDivision } from '../matches/results-version';
import { StandingsQueueService } from '../matches/standings-queue.service';
import { requireTeamAccess } from '../orgs/team-access';
import { requireSport, SPORT_REGISTRY } from '../sports/sport-registry.provider';
import {
  COMPETITION_NOT_FOUND,
  compareText,
  DIVISION_NOT_FOUND,
  fromDateOnly,
  invalid,
  lockSeason,
  PLAYER_NOT_FOUND,
  SEASON_NOT_FOUND,
  sportOfDivision,
  sportOfSeason,
  TEAM_NOT_FOUND,
  toDateOnly,
} from './common';
import type {
  CreateCompetitionDto,
  CreateDivisionDto,
  CreateSeasonDto,
  SetSquadDto,
  UpdateCompetitionDto,
} from './dto';
import { isRealDate } from './fixture-time';

export interface CompetitionView {
  id: string;
  name: string;
  sport: string;
  /** For matches that get their result from now on: the others keep what they had. */
  refereeMustSign: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SeasonView {
  id: string;
  competitionId: string;
  name: string;
  /** YYYY-MM-DD */
  startsOn: string;
  endsOn: string;
  /** null when the season uses the sport's default table. */
  tableConfig: TableConfig | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DivisionView {
  id: string;
  seasonId: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

/** A player as shown in a squad: never the date of birth. */
export interface SquadPlayerView {
  id: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  gender: string;
  photoUrl: string | null;
}

export interface SquadView {
  seasonId: string;
  teamId: string;
  members: {
    playerId: string;
    shirtNumber: number | null;
    position: string | null;
    player: SquadPlayerView;
  }[];
}

const competitionView = (c: Prisma.CompetitionGetPayload<object>): CompetitionView => ({
  id: c.id,
  name: c.name,
  sport: c.sport,
  refereeMustSign: c.refereeMustSign,
  archivedAt: c.archivedAt,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

const seasonView = (s: Prisma.SeasonGetPayload<object>): SeasonView => ({
  id: s.id,
  competitionId: s.competitionId,
  name: s.name,
  startsOn: fromDateOnly(s.startsOn),
  endsOn: fromDateOnly(s.endsOn),
  tableConfig: s.tableConfig === null ? null : (s.tableConfig as unknown as TableConfig),
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

const divisionView = (d: Prisma.DivisionGetPayload<object>): DivisionView => ({
  id: d.id,
  seasonId: d.seasonId,
  name: d.name,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});

@Injectable()
export class CompetitionsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly queue: StandingsQueueService,
  ) {}

  // ---------------------------------------------------------- competitions

  async createCompetition(ctx: ClubCtx, dto: CreateCompetitionDto): Promise<CompetitionView> {
    const sport = requireSport(this.registry, dto.sport);
    const row = await ctx.db.$transaction(async (tx) => {
      const created = await tx.competition.create({
        data: {
          organisationId: ctx.orgId,
          name: dto.name,
          sport: sport.key,
          refereeMustSign: dto.refereeMustSign ?? false,
        },
      });
      await audit(tx, ctx, 'competition.create', 'Competition', created.id, {
        name: created.name,
        sport: created.sport,
      });
      return created;
    });
    return competitionView(row);
  }

  async listCompetitions(ctx: ClubCtx): Promise<CompetitionView[]> {
    const rows = await ctx.db.competition.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(competitionView);
  }

  async getCompetition(ctx: ClubCtx, id: string): Promise<CompetitionView> {
    if (!isId(id)) throw notFound(COMPETITION_NOT_FOUND);
    const row = await ctx.db.competition.findUnique({ where: { id } });
    if (!row) throw notFound(COMPETITION_NOT_FOUND);
    return competitionView(row);
  }

  /** Touches no match: each has kept the setting that it got its result with. */
  async updateCompetition(
    ctx: ClubCtx,
    id: string,
    { refereeMustSign }: UpdateCompetitionDto,
  ): Promise<CompetitionView> {
    if (!isId(id)) throw notFound(COMPETITION_NOT_FOUND);
    const row = await ctx.db.$transaction(async (tx) => {
      const changed =
        refereeMustSign !== undefined &&
        (await tx.competition.updateMany({
          where: { id, refereeMustSign: !refereeMustSign },
          data: { refereeMustSign },
        }));
      if (changed && changed.count > 0) {
        await audit(tx, ctx, 'competition.update', 'Competition', id, { refereeMustSign });
      }
      return tx.competition.findUnique({ where: { id } });
    });
    if (!row) throw notFound(COMPETITION_NOT_FOUND);
    return competitionView(row);
  }

  // --------------------------------------------------------------- seasons

  async createSeason(
    ctx: ClubCtx,
    competitionId: string,
    dto: CreateSeasonDto,
  ): Promise<SeasonView> {
    await this.getCompetition(ctx, competitionId);
    if (!isRealDate(dto.startsOn) || !isRealDate(dto.endsOn) || dto.endsOn < dto.startsOn) {
      throw invalid('seasons.invalidDates');
    }
    try {
      const row = await ctx.db.$transaction(async (tx) => {
        const created = await tx.season.create({
          data: {
            organisationId: ctx.orgId,
            competitionId,
            name: dto.name,
            startsOn: toDateOnly(dto.startsOn),
            endsOn: toDateOnly(dto.endsOn),
          },
        });
        await audit(tx, ctx, 'season.create', 'Season', created.id, {
          competitionId,
          name: created.name,
        });
        return created;
      });
      return seasonView(row);
    } catch (err) {
      const code = prismaCode(err);
      if (code === 'P2002') throw new ConflictException({ message: 'seasons.duplicate' });
      if (code === 'P2003') throw notFound(COMPETITION_NOT_FOUND);
      throw err;
    }
  }

  async listSeasons(ctx: ClubCtx, competitionId: string): Promise<SeasonView[]> {
    await this.getCompetition(ctx, competitionId);
    const rows = await ctx.db.season.findMany({
      where: { competitionId },
      orderBy: [{ startsOn: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(seasonView);
  }

  async getSeason(ctx: ClubCtx, id: string): Promise<SeasonView> {
    if (!isId(id)) throw notFound(SEASON_NOT_FOUND);
    const row = await ctx.db.season.findUnique({ where: { id } });
    if (!row) throw notFound(SEASON_NOT_FOUND);
    return seasonView(row);
  }

  /** `config: null` restores the sport's default table. */
  async setTableConfig(
    ctx: ClubCtx,
    seasonId: string,
    config: Record<string, unknown> | null,
  ): Promise<SeasonView> {
    const sport = requireSport(this.registry, await sportOfSeason(ctx.db, seasonId));
    let value: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
    if (config !== null) {
      const parsed = tableConfigSchema.safeParse(config);
      if (!parsed.success) throw invalid('seasons.invalidTableConfig');
      const zero: SideResult = { score: 0 };
      for (const field of sport.sideFields) zero[field] = 0;
      const sideVariables = Object.keys(sport.matchVariables(zero, zero));
      try {
        validateTableConfig(parsed.data as TableConfig, [...BASE_VARIABLES, ...sideVariables]);
      } catch (err) {
        if (err instanceof EquationError) {
          throw new BadRequestException({
            message: 'equations.invalid',
            column: err.column,
            position: err.position,
            code: err.code,
          });
        }
        throw err;
      }
      value = parsed.data as unknown as Prisma.InputJsonValue;
    }
    try {
      const { row, bumped } = await ctx.db.$transaction(async (tx) => {
        // Lock order: the season's divisions (by id), then the season row.
        const divisions = await tx.division.findMany({
          where: { seasonId },
          select: { id: true },
        });
        const bumpedNow = await bumpDivisions(
          tx,
          divisions.map((d) => d.id),
        );
        const updated = await tx.season.update({
          where: { id: seasonId },
          data: { tableConfig: value },
        });
        await audit(tx, ctx, 'season.tableConfig', 'Season', seasonId, { custom: config !== null });
        return { row: updated, bumped: bumpedNow };
      });
      await enqueueBumped(this.queue, ctx.orgId, bumped);
      return seasonView(row);
    } catch (err) {
      if (prismaCode(err) === 'P2025') throw notFound(SEASON_NOT_FOUND);
      throw err;
    }
  }

  // ------------------------------------------------------------- divisions

  async createDivision(
    ctx: ClubCtx,
    seasonId: string,
    dto: CreateDivisionDto,
  ): Promise<DivisionView> {
    await this.getSeason(ctx, seasonId);
    try {
      const row = await ctx.db.$transaction(async (tx) => {
        const created = await tx.division.create({
          data: { organisationId: ctx.orgId, seasonId, name: dto.name },
        });
        await audit(tx, ctx, 'division.create', 'Division', created.id, {
          seasonId,
          name: created.name,
        });
        return created;
      });
      return divisionView(row);
    } catch (err) {
      const code = prismaCode(err);
      if (code === 'P2002') throw new ConflictException({ message: 'divisions.duplicate' });
      if (code === 'P2003') throw notFound(SEASON_NOT_FOUND);
      throw err;
    }
  }

  async listDivisions(ctx: ClubCtx, seasonId: string): Promise<DivisionView[]> {
    await this.getSeason(ctx, seasonId);
    const rows = await ctx.db.division.findMany({
      where: { seasonId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(divisionView);
  }

  async getDivision(ctx: ClubCtx, id: string): Promise<DivisionView> {
    if (!isId(id)) throw notFound(DIVISION_NOT_FOUND);
    const row = await ctx.db.division.findUnique({ where: { id } });
    if (!row) throw notFound(DIVISION_NOT_FOUND);
    return divisionView(row);
  }

  // --------------------------------------------------------------- entries

  async listEntries(ctx: ClubCtx, divisionId: string): Promise<TeamView[]> {
    await this.getDivision(ctx, divisionId);
    return this.readEntries(ctx.db, divisionId);
  }

  private async readEntries(db: TenantTx, divisionId: string): Promise<TeamView[]> {
    const rows = await db.divisionEntry.findMany({
      where: { divisionId },
      include: { team: true },
      orderBy: [{ team: { name: 'asc' } }, { teamId: 'asc' }],
    });
    return rows.map((r) => toTeamView(r.team));
  }

  /** Replaces the entries. Runs under the division's row lock, like fixture generation. */
  async setEntries(ctx: ClubCtx, divisionId: string, teamIds: string[]): Promise<TeamView[]> {
    let bumped: BumpedDivision[];
    try {
      bumped = await ctx.db.$transaction(async (tx) => {
        // Raising the version takes the division's row lock, like lockDivision does.
        const raised = await bumpDivisions(tx, [divisionId]);
        if (new Set(teamIds).size !== teamIds.length) throw invalid('divisions.duplicateTeams');
        const sport = await sportOfDivision(tx, divisionId);
        if (!teamIds.every(isId)) throw notFound(TEAM_NOT_FOUND);
        const teams = await tx.team.findMany({
          where: { id: { in: teamIds } },
          select: { id: true, sport: true, archivedAt: true },
        });
        const byId = new Map(teams.map((t) => [t.id, t]));
        if (teamIds.some((id) => !byId.has(id))) throw notFound(TEAM_NOT_FOUND);

        const current = await tx.divisionEntry.findMany({
          where: { divisionId },
          select: { teamId: true },
        });
        const present = new Set(current.map((e) => e.teamId));
        for (const id of teamIds) {
          const team = byId.get(id);
          if (!team) continue;
          if (team.sport !== sport) throw invalid('teams.wrongSport');
          if (team.archivedAt !== null && !present.has(id)) throw invalid('teams.archived');
        }

        const wanted = new Set(teamIds);
        const removed = [...present].filter((id) => !wanted.has(id));
        const added = teamIds.filter((id) => !present.has(id));
        if (removed.length > 0) {
          const used = await tx.fixture.count({
            where: {
              divisionId,
              OR: [{ homeTeamId: { in: removed } }, { awayTeamId: { in: removed } }],
            },
          });
          if (used > 0) throw new ConflictException({ message: 'divisions.teamHasFixtures' });
          await tx.divisionEntry.deleteMany({ where: { divisionId, teamId: { in: removed } } });
        }
        if (added.length > 0) {
          await tx.divisionEntry.createMany({
            data: added.map((teamId) => ({ organisationId: ctx.orgId, divisionId, teamId })),
          });
        }
        await audit(tx, ctx, 'division.entries', 'Division', divisionId, {
          count: teamIds.length,
          added: added.sort(compareText),
          removed: removed.sort(compareText),
        });
        return raised;
      });
    } catch (err) {
      if (prismaCode(err) === 'P2003') throw notFound(TEAM_NOT_FOUND);
      throw err;
    }
    await enqueueBumped(this.queue, ctx.orgId, bumped);
    return this.readEntries(ctx.db, divisionId);
  }

  // ---------------------------------------------------------------- squads

  async getSquad(ctx: ClubCtx, seasonId: string, teamId: string): Promise<SquadView> {
    await this.getSeason(ctx, seasonId);
    if (!isId(teamId)) throw notFound(TEAM_NOT_FOUND);
    const team = await ctx.db.team.findUnique({ where: { id: teamId }, select: { id: true } });
    if (!team) throw notFound(TEAM_NOT_FOUND);
    return this.readSquad(ctx.db, seasonId, teamId);
  }

  private async readSquad(db: TenantTx, seasonId: string, teamId: string): Promise<SquadView> {
    const rows = await db.squadMember.findMany({
      where: { seasonId, teamId },
      include: {
        // No dateOfBirth: players may be children.
        player: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            displayName: true,
            gender: true,
            photoUrl: true,
          },
        },
      },
      orderBy: [
        { player: { lastName: 'asc' } },
        { player: { firstName: 'asc' } },
        { playerId: 'asc' },
      ],
    });
    return {
      seasonId,
      teamId,
      members: rows.map((r) => ({
        playerId: r.playerId,
        shirtNumber: r.shirtNumber,
        position: r.position,
        player: r.player,
      })),
    };
  }

  /**
   * Replaces a team's squad for a season; members already present keep their rows. 403 for a
   * team the caller may not act for.
   */
  async setSquad(
    ctx: ClubCtx,
    seasonId: string,
    teamId: string,
    dto: SetSquadDto,
  ): Promise<SquadView> {
    return ctx.db.$transaction(async (tx) => {
      await lockSeason(tx, seasonId);
      await requireTeamAccess(tx, ctx, teamId);
      const sportKey = await sportOfSeason(tx, seasonId);
      const sport = requireSport(this.registry, sportKey);
      if (!isId(teamId)) throw notFound(TEAM_NOT_FOUND);
      const team = await tx.team.findUnique({
        where: { id: teamId },
        select: { id: true, sport: true },
      });
      if (!team) throw notFound(TEAM_NOT_FOUND);
      if (team.sport !== sportKey) throw invalid('teams.wrongSport');

      const members = dto.members;
      const playerIds = members.map((m) => m.playerId);
      if (new Set(playerIds).size !== playerIds.length) throw invalid('players.duplicateInSquad');
      const positions = new Set(sport.positions.map((p) => p.key));
      for (const m of members) {
        if (m.position != null && !positions.has(m.position))
          throw invalid('players.invalidPosition');
      }
      if (!playerIds.every(isId)) throw notFound(PLAYER_NOT_FOUND);
      const players = await tx.player.findMany({
        where: { id: { in: playerIds } },
        select: { id: true, archivedAt: true },
      });
      const playerById = new Map(players.map((p) => [p.id, p]));
      if (playerIds.some((id) => !playerById.has(id))) throw notFound(PLAYER_NOT_FOUND);

      const existing = await tx.squadMember.findMany({ where: { seasonId, teamId } });
      const present = new Map(existing.map((e) => [e.playerId, e]));
      for (const id of playerIds) {
        if (!present.has(id) && playerById.get(id)?.archivedAt != null) {
          throw invalid('players.archived');
        }
      }

      const wanted = new Set(playerIds);
      const removed = existing.filter((e) => !wanted.has(e.playerId)).map((e) => e.id);
      if (removed.length > 0) await tx.squadMember.deleteMany({ where: { id: { in: removed } } });
      const created: Prisma.SquadMemberCreateManyInput[] = [];
      for (const m of members) {
        const shirtNumber = m.shirtNumber ?? null;
        const position = m.position ?? null;
        const row = present.get(m.playerId);
        if (!row) {
          created.push({
            organisationId: ctx.orgId,
            seasonId,
            teamId,
            playerId: m.playerId,
            shirtNumber,
            position,
          });
        } else if (row.shirtNumber !== shirtNumber || row.position !== position) {
          await tx.squadMember.update({ where: { id: row.id }, data: { shirtNumber, position } });
        }
      }
      await markIfAgeGroup(tx, teamId, playerIds);
      if (created.length > 0) await tx.squadMember.createMany({ data: created });
      await audit(tx, ctx, 'squad.replace', 'Squad', teamId, { seasonId, count: members.length });
      return this.readSquad(tx, seasonId, teamId);
    });
  }
}
