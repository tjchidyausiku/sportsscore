import { Controller, Get, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicSiteGuard, Site, type PublicSiteCtx } from './public-site.guard';
import { PublicSitesService } from './public-sites.service';
import { RateLimitGuard } from './rate-limit.guard';
import type { PublicCompetition, PublicSite } from './views';

@Controller('public/sites/:slug')
@UseGuards(RateLimitGuard, PublicSiteGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicSitesController {
  constructor(private readonly sites: PublicSitesService) {}

  @Get()
  get(@Site() site: PublicSiteCtx): Promise<PublicSite> {
    return this.sites.get(site);
  }

  @Get('competitions')
  competitions(@Site() site: PublicSiteCtx): Promise<PublicCompetition[]> {
    return this.sites.competitions(site);
  }
}
