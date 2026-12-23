import { Controller, Get, Query, Res, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicCalendarService } from './public-calendar.service';
import { PublicSiteGuard, Site, type PublicSiteCtx } from './public-site.guard';
import { RateLimitGuard } from './rate-limit.guard';

@Controller('public/sites/:slug')
@UseGuards(RateLimitGuard, PublicSiteGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicCalendarController {
  constructor(private readonly calendar: PublicCalendarService) {}

  @Get('calendar.ics')
  async feed(
    @Site() site: PublicSiteCtx,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const body = await this.calendar.feed(site, query);
    // Set only now: an error stays JSON.
    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="calendar.ics"',
    });
    return body;
  }
}
