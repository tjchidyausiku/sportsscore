import { Controller, Get, Param, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicNewsService, type RawNewsQuery } from './public-news.service';
import { PublicSiteGuard, Site, type PublicSiteCtx } from './public-site.guard';
import { RateLimitGuard } from './rate-limit.guard';
import type { PublicNewsPage, PublicNewsPost } from './views';

@Controller('public/sites/:slug/news')
@UseGuards(RateLimitGuard, PublicSiteGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicNewsController {
  constructor(private readonly news: PublicNewsService) {}

  @Get()
  list(@Site() site: PublicSiteCtx, @Query() query: RawNewsQuery): Promise<PublicNewsPage> {
    return this.news.list(site, query);
  }

  @Get(':postSlug')
  get(@Site() site: PublicSiteCtx, @Param('postSlug') postSlug: string): Promise<PublicNewsPost> {
    return this.news.get(site, postSlug);
  }
}
