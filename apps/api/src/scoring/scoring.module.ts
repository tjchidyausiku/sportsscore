import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MatchesModule } from '../matches/matches.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SportsModule } from '../sports/sports.module';
import { FlagsService } from './flags.service';
import { PackService } from './pack.service';
import { ScoringController, WaitingController } from './scoring.controller';
import { SeatsService } from './seats';
import { SigningService } from './signing.service';
import { SyncService } from './sync.service';
import { WaitingService } from './waiting.service';

@Module({
  imports: [AuthModule, OrgsModule, SportsModule, MatchesModule],
  controllers: [ScoringController, WaitingController],
  providers: [FlagsService, PackService, SeatsService, SigningService, SyncService, WaitingService],
})
export class ScoringModule {}
