import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { STANDINGS_QUEUE, standingsJobId, type StandingsJob } from '@ss/jobs';
import { CONFIG, type AppConfig } from '../config';
import { boundedBackoff } from '../redis.service';

/** `enqueue` gives up after this long: a result is saved whether or not Redis answers. */
const ENQUEUE_DEADLINE_MS = 1500;
/** How long `enqueue` waits for a connection that is still being (re)established. */
const READY_WAIT_MS = 500;
const CLOSE_DEADLINE_MS = 1000;
/**
 * ioredis's `disconnect` starts a timer of this length to destroy a socket that does not
 * close. If the socket is already gone (Redis is down) nothing clears that timer, so its
 * default of 2 seconds would keep the process alive that long after shutdown.
 */
const DISCONNECT_TIMEOUT_MS = 100;

const sleep = (ms: number): Promise<'timeout'> =>
  new Promise((resolve) => setTimeout(() => resolve('timeout'), ms).unref());

/**
 * Publishes standings recomputation jobs. It owns an ioredis connection with
 * `maxRetriesPerRequest: null` (BullMQ's requirement), which means commands wait
 * for Redis forever. So every wait here has a deadline, and failures are logged
 * and swallowed: the result that caused the job is already committed, and
 * `GET standings` re-enqueues while the table is stale.
 */
@Injectable()
export class StandingsQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(StandingsQueueService.name);
  private readonly connection: Redis;
  private readonly queue: Queue<StandingsJob>;
  private closing = false;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.connection = new Redis(config.REDIS_URL, {
      maxRetriesPerRequest: null,
      connectTimeout: 1000,
      disconnectTimeout: DISCONNECT_TIMEOUT_MS,
      // Stop retrying once shut down, or a pending retry timer keeps the process alive.
      retryStrategy: (times) => (this.closing ? null : boundedBackoff(times)),
    });
    this.connection.on('error', () => undefined);
    this.queue = new Queue<StandingsJob>(STANDINGS_QUEUE, {
      connection: this.connection,
      prefix: config.QUEUE_PREFIX,
    });
    this.queue.on('error', () => undefined);
  }

  /** Give the connection a moment to come up so the first request does not race it. */
  async onModuleInit(): Promise<void> {
    await this.waitReady(READY_WAIT_MS);
  }

  /** Never throws; returns within about 1.5 seconds even when Redis is unreachable. */
  async enqueue(job: StandingsJob): Promise<void> {
    const started = Date.now();
    try {
      if (!(await this.waitReady(READY_WAIT_MS))) {
        this.log.warn(`standings job ${standingsJobId(job)} not queued: Redis is not reachable`);
        return;
      }
      const remaining = Math.max(ENQUEUE_DEADLINE_MS - (Date.now() - started), 1);
      const add = this.queue.add('compute', job, {
        jobId: standingsJobId(job),
        removeOnComplete: true,
        removeOnFail: true,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      });
      // If the deadline wins, the add may still settle later: it must not become unhandled.
      add.catch(() => undefined);
      if ((await Promise.race([add, sleep(remaining)])) === 'timeout') {
        this.log.warn(`standings job ${standingsJobId(job)} not queued: Redis did not answer`);
      }
    } catch (err) {
      this.log.warn(
        `standings job ${standingsJobId(job)} not queued: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await Promise.race([this.queue.close().catch(() => undefined), sleep(CLOSE_DEADLINE_MS)]);
    if (this.connection.status === 'ready') {
      await Promise.race([this.connection.quit().catch(() => undefined), sleep(CLOSE_DEADLINE_MS)]);
    }
    if (this.connection.status !== 'end') this.connection.disconnect();
  }

  /** True once the connection is ready, false if it is not within `ms`. Leaves no listeners behind. */
  private waitReady(ms: number): Promise<boolean> {
    if (this.connection.status === 'ready') return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(timer);
        this.connection.off('ready', onReady);
        resolve(ok);
      };
      const onReady = (): void => done(true);
      const timer = setTimeout(() => done(false), ms);
      this.connection.once('ready', onReady);
      if (this.connection.status === 'wait') this.connection.connect().catch(() => undefined);
    });
  }
}
