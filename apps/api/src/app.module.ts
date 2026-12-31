import type { RedisOptions } from 'ioredis';
import { DynamicModule, Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { ClubModule } from './club/club.module';
import { CompetitionsModule } from './competitions/competitions.module';
import { CONFIG, type AppConfig } from './config';
import { DevicesModule } from './devices/devices.module';
import { LiveModule } from './live/live.module';
import { MatchesModule } from './matches/matches.module';
import { MediaModule } from './media/media.module';
import { HealthController } from './health/health.controller';
import { OfficialsModule } from './officials/officials.module';
import { OrgsModule } from './orgs/orgs.module';
import { PublicModule } from './public/public.module';
import { PrismaService } from './prisma.service';
import { REDIS_OPTIONS, RedisService } from './redis.service';
import { ScoringModule } from './scoring/scoring.module';
import { SitesModule } from './sites/sites.module';
import { SportsModule } from './sports/sports.module';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, redisOptions: Partial<RedisOptions> = {}): DynamicModule {
    return {
      module: AppModule,
      // Global so feature modules (AuthModule, ...) can inject CONFIG and PrismaService.
      global: true,
      imports: [
        AuthModule,
        OrgsModule,
        SportsModule,
        ClubModule,
        CompetitionsModule,
        MatchesModule,
        ScoringModule,
        OfficialsModule,
        SitesModule,
        MediaModule,
        PublicModule,
        DevicesModule,
        LiveModule,
      ],
      controllers: [HealthController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: REDIS_OPTIONS, useValue: redisOptions },
        PrismaService,
        RedisService,
      ],
      exports: [CONFIG, PrismaService, RedisService],
    };
  }
}
