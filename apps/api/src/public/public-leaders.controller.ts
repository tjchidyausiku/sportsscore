import { Controller, Get, Param, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicLeadersService } from './public-leaders.service';
import { PublicSiteGuard, Site, type PublicSiteCtx } from './public-site.guard';
import { RateLimitGuard } from './rate-limit.guard';
import type { PublicLeaders } from './views';

@Controller('public/sites/:slug/divisions/:id/leaders')
@UseGuards(RateLimitGuard, PublicSiteGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicLeadersController {
  constructor(private readonly leaders: PublicLeadersService) {}

  @Get()
  get(@Site() site: PublicSiteCtx, @Param('id') id: string): Promise<PublicLeaders> {
    return this.leaders.get(site, id);
  }
}
