import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { CreateFixtureDto, GenerateFixturesDto, ListFixturesQuery, UpdateFixtureDto } from './dto';
import { Expected, type ExpectedMatch } from '../matches/expected';
import { FixturesService, type FixturePage, type FixtureView } from './fixtures.service';

@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
export class FixturesController {
  constructor(private readonly fixtures: FixturesService) {}

  @Post('divisions/:divisionId/fixtures/generate')
  @Roles(...ADMIN_ROLES)
  generate(
    @Ctx() ctx: ClubCtx,
    @Param('divisionId') divisionId: string,
    @Body() dto: GenerateFixturesDto,
  ): Promise<FixtureView[]> {
    return this.fixtures.generate(ctx, divisionId, dto);
  }

  @Post('divisions/:divisionId/fixtures')
  @Roles(...ADMIN_ROLES)
  create(
    @Ctx() ctx: ClubCtx,
    @Param('divisionId') divisionId: string,
    @Body() dto: CreateFixtureDto,
  ): Promise<FixtureView> {
    return this.fixtures.create(ctx, divisionId, dto);
  }

  @Get('divisions/:divisionId/fixtures')
  list(
    @Ctx() ctx: ClubCtx,
    @Param('divisionId') divisionId: string,
    @Query() query: ListFixturesQuery,
  ): Promise<FixturePage> {
    return this.fixtures.list(ctx, divisionId, query);
  }

  /** Deletes the division's whole fixture list; 409 once a match is on, or a result or event exists. */
  @Delete('divisions/:divisionId/fixtures')
  @Roles(...ADMIN_ROLES)
  removeAll(
    @Ctx() ctx: ClubCtx,
    @Param('divisionId') divisionId: string,
  ): Promise<{ deleted: number }> {
    return this.fixtures.removeAll(ctx, divisionId);
  }

  @Get('fixtures/:fixtureId')
  get(@Ctx() ctx: ClubCtx, @Param('fixtureId') fixtureId: string): Promise<FixtureView> {
    return this.fixtures.get(ctx, fixtureId);
  }

  @Patch('fixtures/:fixtureId')
  @Roles(...ADMIN_ROLES)
  update(
    @Ctx() ctx: ClubCtx,
    @Param('fixtureId') fixtureId: string,
    @Body() dto: UpdateFixtureDto,
    @Expected() expected: ExpectedMatch,
  ): Promise<FixtureView> {
    return this.fixtures.update(ctx, fixtureId, dto, expected);
  }
}
