import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MatchesModule } from '../matches/matches.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SportsModule } from '../sports/sports.module';
import { FlagsService } from './flags.service';
import { PackService } from './pack.service';
import { ScoringController } from './scoring.controller';
import { SeatsService } from './seats';
import { SyncService } from './sync.service';

@Module({
  imports: [AuthModule, OrgsModule, SportsModule, MatchesModule],
  controllers: [ScoringController],
  providers: [FlagsService, PackService, SeatsService, SyncService],
})
export class ScoringModule {}
