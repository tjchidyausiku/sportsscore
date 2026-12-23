import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import type { AppConfig } from '../config';
import { boundedBackoff } from '../redis.service';
import { liveChannel, parseChange, type LiveChange } from './live-publisher.service';

const WARN_EVERY_MS = 60_000;

/**
 * Listens for changed matches, on a Redis connection of its own (one that
 * subscribes can do nothing else). It connects and subscribes again by itself
 * for as long as it is open.
 */
export class LiveSubscription {
  private readonly log = new Logger(LiveSubscription.name);
  private readonly redis: Redis;
  private readonly channel: string;
  private closing = false;
  private retry: NodeJS.Timeout | undefined;
  private warnedAt = -Infinity;

  /** `onSubscribed` runs each time it starts to listen: messages before that may have been missed. */
  constructor(
    config: AppConfig,
    onChange: (change: LiveChange) => void,
    private readonly onSubscribed: () => void,
  ) {
    this.channel = liveChannel(config);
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
    this.redis.on('error', (err) => this.warn(err));
    this.redis.on('message', (_channel: string, text: string) => {
      const change = parseChange(text);
      if (change) onChange(change);
    });
    this.redis.on('ready', () => void this.subscribe(1));
    this.redis.on('close', () => clearTimeout(this.retry));
  }

  /** Does not wait for Redis, which may be down. */
  open(): void {
    // A failure comes as an 'error' too.
    this.redis.connect().catch(() => undefined);
  }

  close(): void {
    this.closing = true;
    clearTimeout(this.retry);
    if (this.redis.status !== 'end') this.redis.disconnect();
  }

  private async subscribe(attempt: number): Promise<void> {
    try {
      await this.redis.subscribe(this.channel);
    } catch (err) {
      if (this.closing) return;
      this.warn(err);
      // Refused on a connection that works. After a lost one, `ready` comes again.
      if (this.redis.status !== 'ready') return;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => void this.subscribe(attempt + 1), boundedBackoff(attempt));
      return;
    }
    this.onSubscribed();
  }

  /** Once a minute. */
  private warn(err: unknown): void {
    const now = Date.now();
    if (now - this.warnedAt < WARN_EVERY_MS) return;
    this.warnedAt = now;
    this.log.warn(`live scores do not arrive: ${err instanceof Error ? err.message : String(err)}`);
  }
}
