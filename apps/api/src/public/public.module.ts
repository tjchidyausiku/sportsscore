import { Module } from '@nestjs/common';
import { SportsModule } from '../sports/sports.module';
import { PublicCalendarController } from './public-calendar.controller';
import { PublicCalendarService } from './public-calendar.service';
import { PublicMatchesController } from './public-matches.controller';
import { PublicMatchesService } from './public-matches.service';
import { PublicNewsController } from './public-news.controller';
import { PublicNewsService } from './public-news.service';
import { PublicSitesController } from './public-sites.controller';
import { PublicSitesService } from './public-sites.service';
import { PublicTeamsController } from './public-teams.controller';
import { PublicTeamsService } from './public-teams.service';

/** The API without a login: read-only, published organisations only. */
@Module({
  imports: [SportsModule],
  controllers: [
    PublicSitesController,
    PublicMatchesController,
    PublicTeamsController,
    PublicCalendarController,
    PublicNewsController,
  ],
  providers: [
    PublicSitesService,
    PublicMatchesService,
    PublicTeamsService,
    PublicCalendarService,
    PublicNewsService,
  ],
})
export class PublicModule {}
