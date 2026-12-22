import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MatchesModule } from '../matches/matches.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SportsModule } from '../sports/sports.module';
import { PlayersController } from './players.controller';
import { PlayersService } from './players.service';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';
import { VenuesController } from './venues.controller';
import { VenuesService } from './venues.service';

@Module({
  imports: [AuthModule, OrgsModule, SportsModule, MatchesModule],
  controllers: [VenuesController, TeamsController, PlayersController],
  providers: [VenuesService, TeamsService, PlayersService],
})
export class ClubModule {}
