import type { RedisOptions } from 'ioredis';
import { DynamicModule, Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { CONFIG, type AppConfig } from './config';
import { HealthController } from './health/health.controller';
import { OrgsModule } from './orgs/orgs.module';
import { PrismaService } from './prisma.service';
import { REDIS_OPTIONS, RedisService } from './redis.service';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, redisOptions: Partial<RedisOptions> = {}): DynamicModule {
    return {
      module: AppModule,
      // Global so feature modules (AuthModule, ...) can inject CONFIG and PrismaService.
      global: true,
      imports: [AuthModule, OrgsModule],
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
