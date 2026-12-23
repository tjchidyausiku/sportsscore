import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import type { RedisOptions } from 'ioredis';
import type { AppConfig } from './config';

/** Builds the configured Nest app; shared by main.ts and the e2e tests. */
export async function createApp(
  config: AppConfig,
  redisOptions: Partial<RedisOptions> = {},
): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config, redisOptions), {
    logger: ['error', 'warn'],
  });
  app.setGlobalPrefix('v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.enableCors({ origin: config.WEB_ORIGIN });
  app.enableShutdownHooks();
  await app.init();
  return app;
}
