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
import { CreatePlayerDto, ListPlayersQuery, UpdatePlayerDto } from './dto';
import { PlayersService, type PlayerPage, type PlayerView } from './players.service';

@Controller('orgs/:orgId/players')
@UseGuards(JwtGuard, OrgAccessGuard)
export class PlayersController {
  constructor(private readonly players: PlayersService) {}

  @Get()
  list(@Ctx() ctx: ClubCtx, @Query() query: ListPlayersQuery): Promise<PlayerPage> {
    return this.players.list(ctx, query);
  }

  @Post()
  @Roles(...ADMIN_ROLES)
  create(@Ctx() ctx: ClubCtx, @Body() dto: CreatePlayerDto): Promise<PlayerView> {
    return this.players.create(ctx, dto);
  }

  @Get(':playerId')
  get(@Ctx() ctx: ClubCtx, @Param('playerId') playerId: string): Promise<PlayerView> {
    return this.players.get(ctx, playerId);
  }

  @Patch(':playerId')
  @Roles(...ADMIN_ROLES)
  update(
    @Ctx() ctx: ClubCtx,
    @Param('playerId') playerId: string,
    @Body() dto: UpdatePlayerDto,
  ): Promise<PlayerView> {
    return this.players.update(ctx, playerId, dto);
  }

  @Post(':playerId/archive')
  @Roles(...ADMIN_ROLES)
  @HttpCode(HttpStatus.OK)
  archive(@Ctx() ctx: ClubCtx, @Param('playerId') playerId: string): Promise<PlayerView> {
    return this.players.archive(ctx, playerId);
  }
}
