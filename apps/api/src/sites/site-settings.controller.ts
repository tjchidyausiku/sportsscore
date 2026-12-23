import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { JwtGuard } from '../auth/jwt.guard';
import { Ctx, type ClubCtx } from '../club/common';
import { OrgAccessGuard } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import { Roles } from '../orgs/roles.decorator';
import { UpdateSiteSettingsDto } from './dto';
import { SiteSettingsService, type SiteSettingsView } from './site-settings.service';

@Controller('orgs/:orgId/site')
@UseGuards(JwtGuard, OrgAccessGuard)
export class SiteSettingsController {
  constructor(private readonly site: SiteSettingsService) {}

  @Get()
  get(@Ctx() ctx: ClubCtx): Promise<SiteSettingsView> {
    return this.site.get(ctx);
  }

  @Patch()
  @Roles(...ADMIN_ROLES)
  update(@Ctx() ctx: ClubCtx, @Body() dto: UpdateSiteSettingsDto): Promise<SiteSettingsView> {
    return this.site.update(ctx, dto);
  }
}
