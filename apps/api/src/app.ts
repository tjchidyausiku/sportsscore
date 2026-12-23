import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import type { Express, NextFunction, Request, Response } from 'express';
import type { RedisOptions } from 'ioredis';
import type { AppConfig } from './config';

/** Like Express's own routing: whatever the case, whole segments only. */
const PUBLIC_PATH = /^\/v1\/public(\/|$)/i;

type CorsDecision = (err: null, options: CorsOptions) => void;

/** Global prefix, validation, CORS and shutdown hooks; shared by createApp and the e2e helper. */
export function configureApp(app: INestApplication, config: AppConfig): void {
  app.setGlobalPrefix('v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  const express = app.getHttpAdapter().getInstance() as Express;
  // The number of proxies to believe; 0 makes req.ip the connection's own address.
  express.set('trust proxy', config.TRUST_PROXY);
  // Before anything that can fail (CORS, body parsing, routing): only a public
  // answer that succeeded replaces this, so no error is ever cached.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (PUBLIC_PATH.test(req.path)) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Public data may be read from any website, never with credentials.
  const publicCors: CorsOptions = {
    origin: '*',
    methods: 'GET',
    allowedHeaders: '*',
    exposedHeaders: 'Retry-After',
  };
  const ownCors: CorsOptions = { origin: config.WEB_ORIGIN };
  app.enableCors((req: Request, decide: CorsDecision) =>
    decide(null, PUBLIC_PATH.test(req.path) ? publicCors : ownCors),
  );
  app.enableShutdownHooks();
}

/** Builds the configured Nest app; shared by main.ts and the e2e tests. */
export async function createApp(
  config: AppConfig,
  redisOptions: Partial<RedisOptions> = {},
): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config, redisOptions), {
    logger: ['error', 'warn'],
  });
  configureApp(app, config);
  await app.init();
  return app;
}
