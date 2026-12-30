import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import type { FixtureView } from '../competitions/fixtures.service';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES, LINEUP_ROLES, RESULT_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { AdjustmentDto, LogEventDto, SetLineupDto } from './dto';
import { Expected, type ExpectedMatch } from './expected';
import { EventsService, type EventView } from './events.service';
import { LineupsService, type LineupView } from './lineups.service';
import { ResultsService } from './results.service';
import { StandingsService, type AdjustmentView, type StandingsView } from './standings.service';

@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
export class LineupsController {
  constructor(private readonly lineups: LineupsService) {}

  @Put('fixtures/:fixtureId/lineups/:teamId')
  @Roles(...LINEUP_ROLES)
  replace(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Param('teamId') teamId: string,
    @Body() dto: SetLineupDto,
  ): Promise<LineupView> {
    return this.lineups.replace(ctx, fixtureId, teamId, dto);
  }

  @Get('fixtures/:fixtureId/lineups/:teamId')
  get(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Param('teamId') teamId: string,
  ): Promise<LineupView> {
    return this.lineups.get(ctx, fixtureId, teamId);
  }
}

@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post('fixtures/:fixtureId/events')
  @Roles(...RESULT_ROLES)
  log(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() dto: LogEventDto,
  ): Promise<EventView> {
    return this.events.log(ctx, fixtureId, dto);
  }

  @Post('fixtures/:fixtureId/events/:eventId/void')
  @Roles(...RESULT_ROLES)
  @HttpCode(200)
  void(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Param('eventId') eventId: string,
  ): Promise<EventView> {
    return this.events.void(ctx, fixtureId, eventId);
  }

  @Get('fixtures/:fixtureId/events')
  list(@Ctx() ctx: ClubCtx, @Param('fixtureId') fixtureId: string): Promise<EventView[]> {
    return this.events.list(ctx, fixtureId);
  }
}

@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
export class ResultsController {
  constructor(private readonly results: ResultsService) {}

  /**
   * The body is deliberately not a DTO class: both sides are checked against the
   * sport by the service (results.invalid), and class-transformer cannot walk
   * an arbitrary object that has a `constructor` key.
   */
  @Put('fixtures/:fixtureId/result')
  @Roles(...RESULT_ROLES)
  set(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() body: unknown,
    @Expected() expected: ExpectedMatch,
  ): Promise<FixtureView> {
    return this.results.set(ctx, fixtureId, body, expected);
  }

  @Post('fixtures/:fixtureId/result/from-events')
  @Roles(...RESULT_ROLES)
  @HttpCode(200)
  fromEvents(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Expected() expected: ExpectedMatch,
  ): Promise<FixtureView> {
    return this.results.fromEvents(ctx, fixtureId, expected);
  }

  @Delete('fixtures/:fixtureId/result')
  @Roles(...RESULT_ROLES)
  clear(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Expected() expected: ExpectedMatch,
  ): Promise<FixtureView> {
    return this.results.clear(ctx, fixtureId, expected);
  }
}

@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
export class StandingsController {
  constructor(private readonly standings: StandingsService) {}

  @Get('divisions/:divisionId/standings')
  get(@Ctx() ctx: ClubCtx, @Param('divisionId') divisionId: string): Promise<StandingsView> {
    return this.standings.get(ctx, divisionId);
  }

  @Post('divisions/:divisionId/adjustments')
  @Roles(...ADMIN_ROLES)
  adjust(
    @Ctx() ctx: ClubCtx,
    @Param('divisionId') divisionId: string,
    @Body() dto: AdjustmentDto,
  ): Promise<AdjustmentView> {
    return this.standings.adjust(ctx, divisionId, dto);
  }

  @Get('divisions/:divisionId/adjustments')
  list(@Ctx() ctx: ClubCtx, @Param('divisionId') divisionId: string): Promise<AdjustmentView[]> {
    return this.standings.listAdjustments(ctx, divisionId);
  }
}
