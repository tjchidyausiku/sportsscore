import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MatchesModule } from '../matches/matches.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SportsModule } from '../sports/sports.module';
import { PackService } from './pack.service';
import { ScoringController } from './scoring.controller';
import { SyncService } from './sync.service';

@Module({
  imports: [AuthModule, OrgsModule, SportsModule, MatchesModule],
  controllers: [ScoringController],
  providers: [PackService, SyncService],
})
export class ScoringModule {}
