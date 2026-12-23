import { Module } from '@nestjs/common';
import { PublicSitesController } from './public-sites.controller';
import { PublicSitesService } from './public-sites.service';

/** The API without a login: read-only, published organisations only. */
@Module({
  controllers: [PublicSitesController],
  providers: [PublicSitesService],
})
export class PublicModule {}
