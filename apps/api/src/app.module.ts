import { DynamicModule, Module } from '@nestjs/common';
import { CONFIG, type AppConfig } from './config';
import { HealthController } from './health/health.controller';
import { PrismaService } from './prisma.service';
import { RedisService } from './redis.service';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [{ provide: CONFIG, useValue: config }, PrismaService, RedisService],
      exports: [CONFIG, PrismaService, RedisService],
    };
  }
}
