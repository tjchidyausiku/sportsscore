import { Body, Controller, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import type { TeamView } from '../club/teams.service';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES, LINEUP_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import {
  CompetitionsService,
  type CompetitionView,
  type DivisionView,
  type SeasonView,
  type SquadView,
} from './competitions.service';
import {
  CreateCompetitionDto,
  CreateDivisionDto,
  CreateSeasonDto,
  SetEntriesDto,
  SetSquadDto,
  SetTableConfigDto,
  UpdateCompetitionDto,
} from './dto';

@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
export class CompetitionsController {
  constructor(private readonly competitions: CompetitionsService) {}

  @Post('competitions')
  @Roles(...ADMIN_ROLES)
  createCompetition(
    @Ctx() ctx: ClubCtx,
    @Body() dto: CreateCompetitionDto,
  ): Promise<CompetitionView> {
    return this.competitions.createCompetition(ctx, dto);
  }

  @Get('competitions')
  listCompetitions(@Ctx() ctx: ClubCtx): Promise<CompetitionView[]> {
    return this.competitions.listCompetitions(ctx);
  }

  @Get('competitions/:competitionId')
  getCompetition(
    @Ctx() ctx: ClubCtx,
    @Param('competitionId') competitionId: string,
  ): Promise<CompetitionView> {
    return this.competitions.getCompetition(ctx, competitionId);
  }

  @Patch('competitions/:competitionId')
  @Roles(...ADMIN_ROLES)
  updateCompetition(
    @Ctx() ctx: ClubCtx,
    @Param('competitionId') competitionId: string,
    @Body() dto: UpdateCompetitionDto,
  ): Promise<CompetitionView> {
    return this.competitions.updateCompetition(ctx, competitionId, dto);
  }

  @Post('competitions/:competitionId/seasons')
  @Roles(...ADMIN_ROLES)
  createSeason(
    @Ctx() ctx: ClubCtx,
    @Param('competitionId') competitionId: string,
    @Body() dto: CreateSeasonDto,
  ): Promise<SeasonView> {
    return this.competitions.createSeason(ctx, competitionId, dto);
  }

  @Get('competitions/:competitionId/seasons')
  listSeasons(
    @Ctx() ctx: ClubCtx,
    @Param('competitionId') competitionId: string,
  ): Promise<SeasonView[]> {
    return this.competitions.listSeasons(ctx, competitionId);
  }

  @Get('seasons/:seasonId')
  getSeason(@Ctx() ctx: ClubCtx, @Param('seasonId') seasonId: string): Promise<SeasonView> {
    return this.competitions.getSeason(ctx, seasonId);
  }

  @Put('seasons/:seasonId/table-config')
  @Roles(...ADMIN_ROLES)
  setTableConfig(
    @Ctx() ctx: ClubCtx,
    @Param('seasonId') seasonId: string,
    @Body() dto: SetTableConfigDto,
  ): Promise<SeasonView> {
    return this.competitions.setTableConfig(ctx, seasonId, dto.config);
  }

  @Post('seasons/:seasonId/divisions')
  @Roles(...ADMIN_ROLES)
  createDivision(
    @Ctx() ctx: ClubCtx,
    @Param('seasonId') seasonId: string,
    @Body() dto: CreateDivisionDto,
  ): Promise<DivisionView> {
    return this.competitions.createDivision(ctx, seasonId, dto);
  }

  @Get('seasons/:seasonId/divisions')
  listDivisions(@Ctx() ctx: ClubCtx, @Param('seasonId') seasonId: string): Promise<DivisionView[]> {
    return this.competitions.listDivisions(ctx, seasonId);
  }

  @Get('divisions/:divisionId')
  getDivision(@Ctx() ctx: ClubCtx, @Param('divisionId') divisionId: string): Promise<DivisionView> {
    return this.competitions.getDivision(ctx, divisionId);
  }

  @Put('divisions/:divisionId/teams')
  @Roles(...ADMIN_ROLES)
  setEntries(
    @Ctx() ctx: ClubCtx,
    @Param('divisionId') divisionId: string,
    @Body() dto: SetEntriesDto,
  ): Promise<TeamView[]> {
    return this.competitions.setEntries(ctx, divisionId, dto.teamIds);
  }

  @Get('divisions/:divisionId/teams')
  listEntries(@Ctx() ctx: ClubCtx, @Param('divisionId') divisionId: string): Promise<TeamView[]> {
    return this.competitions.listEntries(ctx, divisionId);
  }

  @Put('seasons/:seasonId/teams/:teamId/squad')
  @Roles(...LINEUP_ROLES)
  setSquad(
    @Ctx() ctx: ClubCtx,
    @Param('seasonId') seasonId: string,
    @Param('teamId') teamId: string,
    @Body() dto: SetSquadDto,
  ): Promise<SquadView> {
    return this.competitions.setSquad(ctx, seasonId, teamId, dto);
  }

  @Get('seasons/:seasonId/teams/:teamId/squad')
  getSquad(
    @Ctx() ctx: ClubCtx,
    @Param('seasonId') seasonId: string,
    @Param('teamId') teamId: string,
  ): Promise<SquadView> {
    return this.competitions.getSquad(ctx, seasonId, teamId);
  }
}
