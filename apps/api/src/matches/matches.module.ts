import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SportsModule } from '../sports/sports.module';
import {
  EventsController,
  LineupsController,
  ResultsController,
  StandingsController,
} from './matches.controller';
import { EventsService } from './events.service';
import { LineupsService } from './lineups.service';
import { ResultsService } from './results.service';
import { StandingsQueueService } from './standings-queue.service';
import { StandingsService } from './standings.service';

@Module({
  imports: [AuthModule, OrgsModule, SportsModule],
  controllers: [LineupsController, EventsController, ResultsController, StandingsController],
  providers: [
    LineupsService,
    EventsService,
    ResultsService,
    StandingsService,
    StandingsQueueService,
  ],
  // The other modules raise `Division.resultsVersion` and queue a job when they change what a table shows.
  exports: [StandingsQueueService],
})
export class MatchesModule {}
