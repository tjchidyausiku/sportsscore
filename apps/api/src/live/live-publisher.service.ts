import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../config';
import { RedisService } from '../redis.service';

/** Messages that may wait for Redis at once; more are dropped. */
export const MAX_WAITING = 1000;
const WARN_EVERY_MS = 60_000;

/** A match that changed, as it travels between API processes. */
export interface LiveChange {
  orgId: string;
  fixtureId: string;
}

/** The Redis channel all API processes of one installation share. */
export const liveChannel = (config: AppConfig): string => `${config.QUEUE_PREFIX}:live`;

/** Null for anything but a LiveChange. */
export function parseChange(text: string): LiveChange | null {
  try {
    const value = JSON.parse(text) as Partial<LiveChange> | null;
    if (typeof value?.orgId !== 'string' || typeof value.fixtureId !== 'string') return null;
    return { orgId: value.orgId, fixtureId: value.fixtureId };
  } catch {
    return null;
  }
}

/** Tells every API process that a match changed, for the people who watch it. */
@Injectable()
export class LivePublisher {
  private readonly log = new Logger(LivePublisher.name);
  private readonly channel: string;
  private waiting = 0;
  private warnedAt = -Infinity;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    private readonly redis: RedisService,
  ) {
    this.channel = liveChannel(config);
  }

  /**
   * Call it once after the commit of any write that changes what the public match
   * shows. It returns at once and never throws. A message Redis does not take is
   * lost: watchers then get the match with its next change, or when a
   * LiveSubscription that lost Redis too listens again.
   */
  changed(orgId: string, fixtureId: string): void {
    if (this.waiting >= MAX_WAITING) return;
    this.waiting += 1;
    void this.send({ orgId, fixtureId });
  }

  private async send(change: LiveChange): Promise<void> {
    try {
      // Fails soon while Redis is down: RedisService retries a command once.
      await this.redis.publish(this.channel, JSON.stringify(change));
    } catch (err) {
      const now = Date.now();
      if (now - this.warnedAt < WARN_EVERY_MS) return;
      this.warnedAt = now;
      this.log.warn(
        `live scores are not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.waiting -= 1;
    }
  }
}
