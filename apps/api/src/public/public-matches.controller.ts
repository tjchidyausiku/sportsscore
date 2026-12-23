import { Controller, Get, Param, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicMatchesService, type RawFixturesQuery } from './public-matches.service';
import { PublicSiteGuard, Site, type PublicSiteCtx } from './public-site.guard';
import { RateLimitGuard } from './rate-limit.guard';
import type { PublicFixturePage, PublicMatch, PublicStandings } from './views';

@Controller('public/sites/:slug')
@UseGuards(RateLimitGuard, PublicSiteGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicMatchesController {
  constructor(private readonly matches: PublicMatchesService) {}

  @Get('fixtures')
  list(@Site() site: PublicSiteCtx, @Query() query: RawFixturesQuery): Promise<PublicFixturePage> {
    return this.matches.list(site, query);
  }

  @Get('fixtures/:id')
  get(@Site() site: PublicSiteCtx, @Param('id') id: string): Promise<PublicMatch> {
    return this.matches.get(site, id);
  }

  @Get('divisions/:id/standings')
  standings(@Site() site: PublicSiteCtx, @Param('id') id: string): Promise<PublicStandings> {
    return this.matches.standings(site, id);
  }
}
