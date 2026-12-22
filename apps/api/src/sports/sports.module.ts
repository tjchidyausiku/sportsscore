import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SportsController } from './sports.controller';
import { sportRegistryProvider, SPORT_REGISTRY } from './sport-registry.provider';

@Module({
  imports: [AuthModule],
  controllers: [SportsController],
  providers: [sportRegistryProvider],
  exports: [SPORT_REGISTRY],
})
export class SportsModule {}
