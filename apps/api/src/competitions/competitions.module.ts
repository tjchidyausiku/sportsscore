import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OrgsModule } from '../orgs/orgs.module';
import { SportsModule } from '../sports/sports.module';
import { CompetitionsController } from './competitions.controller';
import { CompetitionsService } from './competitions.service';
import { FixturesController } from './fixtures.controller';
import { FixturesService } from './fixtures.service';

@Module({
  imports: [AuthModule, OrgsModule, SportsModule],
  controllers: [CompetitionsController, FixturesController],
  providers: [CompetitionsService, FixturesService],
})
export class CompetitionsModule {}
