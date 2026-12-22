import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { Ctx, type ClubCtx } from './common';
import { CreateTeamDto, ListTeamsQuery, UpdateTeamDto } from './dto';
import { TeamsService, type TeamView } from './teams.service';

@Controller('orgs/:orgId/teams')
@UseGuards(JwtGuard, OrgAccessGuard)
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx, @Query() query: ListTeamsQuery): Promise<TeamView[]> {
    return this.teams.list(ctx, query);
  }

  @Post()
  @Roles(...ADMIN_ROLES)
  create(@Ctx() ctx: ClubCtx, @Body() dto: CreateTeamDto): Promise<TeamView> {
    return this.teams.create(ctx, dto);
  }

  @Get(':teamId')
  get(@Ctx() ctx: ClubCtx, @Param('teamId') teamId: string): Promise<TeamView> {
    return this.teams.get(ctx, teamId);
  }

  @Patch(':teamId')
  @Roles(...ADMIN_ROLES)
  update(
    @Ctx() ctx: ClubCtx,
    @Param('teamId') teamId: string,
    @Body() dto: UpdateTeamDto,
  ): Promise<TeamView> {
    return this.teams.update(ctx, teamId, dto);
  }

  @Post(':teamId/archive')
  @Roles(...ADMIN_ROLES)
  @HttpCode(HttpStatus.OK)
  archive(@Ctx() ctx: ClubCtx, @Param('teamId') teamId: string): Promise<TeamView> {
    return this.teams.archive(ctx, teamId);
  }
}
