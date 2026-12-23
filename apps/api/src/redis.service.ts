import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import Redis, { type RedisOptions } from 'ioredis';
import { CONFIG, type AppConfig } from './config';

export const REDIS_OPTIONS = Symbol('REDIS_OPTIONS');

/** Bounded linear backoff: 200ms, 400ms, ... capped at 2s. Never gives up. */
export function boundedBackoff(times: number): number {
  return Math.min(times * 200, 2000);
}

export function defaultRedisOptions(): RedisOptions {
  return {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    // disconnect() while Redis is down leaves a timer this long, which delays exit (default 2 s).
    disconnectTimeout: 100,
    retryStrategy: boundedBackoff,
  };
}

@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Optional() @Inject(REDIS_OPTIONS) overrides?: Partial<RedisOptions>,
  ) {
    super(config.REDIS_URL, { ...defaultRedisOptions(), ...overrides });
    // Health reports connection problems; avoid unhandled 'error' events.
    this.on('error', () => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    // disconnect() on an already-ended connection leaves a 2s timer behind.
    if (this.status === 'ready') await this.quit().catch(() => undefined);
    if (this.status !== 'end') this.disconnect();
  }
}
