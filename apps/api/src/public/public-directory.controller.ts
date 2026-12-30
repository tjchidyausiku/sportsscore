import { Controller, Get, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { PublicCacheInterceptor } from './cache.interceptor';
import { PublicDirectoryService, type RawDirectoryQuery } from './public-directory.service';
import { RateLimitGuard } from './rate-limit.guard';
import type { PublicDirectoryPage } from './views';

@Controller('public/directory')
@UseGuards(RateLimitGuard)
@UseInterceptors(PublicCacheInterceptor)
export class PublicDirectoryController {
  constructor(private readonly directory: PublicDirectoryService) {}

  @Get()
  list(@Query() query: RawDirectoryQuery): Promise<PublicDirectoryPage> {
    return this.directory.list(query);
  }
}
