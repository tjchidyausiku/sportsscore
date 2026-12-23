import { Controller, Get, Param, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicSiteGuard, Site, type PublicSiteCtx } from './public-site.guard';
import { PublicTeamsService } from './public-teams.service';
import { RateLimitGuard } from './rate-limit.guard';
import type { PublicTeam, PublicTeamListItem } from './views';

@Controller('public/sites/:slug/teams')
@UseGuards(RateLimitGuard, PublicSiteGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicTeamsController {
  constructor(private readonly teams: PublicTeamsService) {}

  @Get()
  list(@Site() site: PublicSiteCtx): Promise<PublicTeamListItem[]> {
    return this.teams.list(site);
  }

  @Get(':id')
  get(@Site() site: PublicSiteCtx, @Param('id') id: string): Promise<PublicTeam> {
    return this.teams.get(site, id);
  }
}
