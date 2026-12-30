import { Module } from '@nestjs/common';
import { MatchesModule } from '../matches/matches.module';
import { SportsModule } from '../sports/sports.module';
import { PublicCalendarController } from './public-calendar.controller';
import { PublicCalendarService } from './public-calendar.service';
import { PublicDirectoryController } from './public-directory.controller';
import { PublicDirectoryService } from './public-directory.service';
import { PublicLeadersController } from './public-leaders.controller';
import { PublicLeadersService } from './public-leaders.service';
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
  imports: [SportsModule, MatchesModule],
  controllers: [
    PublicSitesController,
    PublicMatchesController,
    PublicTeamsController,
    PublicCalendarController,
    PublicNewsController,
    PublicDirectoryController,
    PublicLeadersController,
  ],
  providers: [
    PublicSitesService,
    PublicMatchesService,
    PublicTeamsService,
    PublicCalendarService,
    PublicNewsService,
    PublicDirectoryService,
    PublicLeadersService,
  ],
  // Live messages show the same match.
  exports: [PublicMatchesService],
})
export class PublicModule {}
