import { Controller, Delete, Param, Put, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Request } from 'express';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { LogosService, type LogoView } from './logos.service';
import { RawImageInterceptor } from './raw-image.interceptor';

/** The PUT body is the image itself; RawImageInterceptor has put it in `req.body`. */
@Controller('orgs/:orgId')
@UseGuards(JwtGuard, OrgAccessGuard)
@Roles(...ADMIN_ROLES)
export class LogosController {
  constructor(private readonly logos: LogosService) {}

  @Put('site/logo')
  @UseInterceptors(RawImageInterceptor)
  setOrgLogo(@Ctx() ctx: ClubCtx, @Req() req: Request): Promise<LogoView> {
    return this.logos.setOrgLogo(ctx, req.body as Buffer);
  }

  @Delete('site/logo')
  removeOrgLogo(@Ctx() ctx: ClubCtx): Promise<LogoView> {
    return this.logos.removeOrgLogo(ctx);
  }

  @Put('teams/:teamId/logo')
  @UseInterceptors(RawImageInterceptor)
  setTeamLogo(
    @Ctx() ctx: ClubCtx,
    @Param('teamId') teamId: string,
    @Req() req: Request,
  ): Promise<LogoView> {
    return this.logos.setTeamLogo(ctx, teamId, req.body as Buffer);
  }

  @Delete('teams/:teamId/logo')
  removeTeamLogo(@Ctx() ctx: ClubCtx, @Param('teamId') teamId: string): Promise<LogoView> {
    return this.logos.removeTeamLogo(ctx, teamId);
  }
}
