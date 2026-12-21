import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { CONFIG, type AppConfig } from './config';

@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  constructor(@Inject(CONFIG) config: AppConfig) {
    super(config.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      retryStrategy: () => null,
    });
    // Health reports connection problems; avoid unhandled 'error' events.
    this.on('error', () => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    // disconnect() on an already-ended connection leaves a 2s timer behind.
    if (this.status === 'ready') await this.quit().catch(() => undefined);
    if (this.status !== 'end') this.disconnect();
  }
}
