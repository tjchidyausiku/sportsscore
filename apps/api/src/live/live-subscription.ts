import Redis from 'ioredis';
import type { AppConfig } from '../config';
import { boundedBackoff } from '../redis.service';
import { liveChannel, parseChange, type LiveChange } from './live-publisher.service';

/**
 * Listens for changed matches, on a Redis connection of its own (one that
 * subscribes can do nothing else). It connects and subscribes again by itself
 * for as long as it is open.
 */
export class LiveSubscription {
  private readonly redis: Redis;
  private closing = false;

  /** `onSubscribed` runs each time it starts to listen: messages before that may have been missed. */
  constructor(config: AppConfig, onChange: (change: LiveChange) => void, onSubscribed: () => void) {
    const channel = liveChannel(config);
    this.redis = new Redis(config.REDIS_URL, {
      lazyConnect: true,
      connectTimeout: 1000,
      // A timer this long can outlast shutdown (see StandingsQueueService).
      disconnectTimeout: 100,
      // Notices a connection that died without a word.
      keepAlive: 10_000,
      // Done below instead, to know when it has happened.
      autoResubscribe: false,
      retryStrategy: (times) => (this.closing ? null : boundedBackoff(times)),
    });
    this.redis.on('error', () => undefined);
    this.redis.on('message', (_channel: string, text: string) => {
      const change = parseChange(text);
      if (change) onChange(change);
    });
    // A subscribe that fails has lost the connection, so `ready` comes again.
    this.redis.on(
      'ready',
      () => void this.redis.subscribe(channel).then(onSubscribed, () => undefined),
    );
  }

  /** Does not wait for Redis, which may be down. */
  open(): void {
    this.redis.connect().catch(() => undefined);
  }

  close(): void {
    this.closing = true;
    if (this.redis.status !== 'end') this.redis.disconnect();
  }
}
