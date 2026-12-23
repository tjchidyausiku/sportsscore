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
import { MatchStateService } from './match-state.service';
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
    MatchStateService,
  ],
  // The other modules raise `Division.resultsVersion` and queue a job when they change what a table shows,
  // and touch the match state when they move a fixture's status.
  exports: [StandingsQueueService, MatchStateService],
})
export class MatchesModule {}
