import { visibleTargets, type PrismaClient } from '@ss/db';
import { NOTIFICATIONS_QUEUE, type NotifyJob } from '@ss/jobs';
import type { SportRegistry } from '@ss/sport-engine';
import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type Redis from 'ioredis';
import { within } from '../deadline';
import { describeFailure } from '../worker';
import { readNews } from './news';
import { PushRequestError, type PushSender } from './push-sender';
import { readReceipts, type ReceiptsJob } from './receipts';
import {
  PHONES_PER_REQUEST,
  PUSH_QUEUE,
  pushJobOptions,
  REQUESTS_PER_SECOND,
  sendJobId,
  sendNews,
  SKIPPED,
  type PushJob,
  type SendJob,
} from './send';

export interface NotificationOptions {
  /** An ioredis connection with `maxRetriesPerRequest: null`. */
  connection: Redis;
  prefix: string;
  prisma: PrismaClient;
  registry: SportRegistry;
  sender: PushSender;
  /** Our Expo project, `@owner/app`: phones with a token of another are forgotten. */
  project?: string;
  log?: (line: string) => void;
  /** The first pause before a failed request is sent again; each next one is twice as long. */
  retryMs?: number;
}

const CLOSE_DEADLINE_MS = 5000;

/**
 * Whether the news was queued before: by an earlier attempt, for a correction of the same
 * goal, or for an earlier finish with the same score. The requests of it that told nobody,
 * because the match had moved on, run again. With the same phones, so that none is told twice.
 */
async function queuedBefore(
  queue: Queue<PushJob>,
  job: NotifyJob,
  version: string,
): Promise<boolean> {
  for (let i = 0; ; i++) {
    const send = await queue.getJob(sendJobId(job, version, i));
    if (!send) return i > 0;
    if (send.returnvalue === SKIPPED) await send.retry('completed', { resetAttemptsMade: true });
  }
}

/**
 * Finds the phones to tell, and queues one job per 100 of them, all at once or none.
 * Gives how many phones, or null when there is nothing to announce.
 */
async function announce(
  { prisma, registry, retryMs }: NotificationOptions,
  queue: Queue<PushJob>,
  job: NotifyJob,
): Promise<number | null> {
  const news = await readNews(prisma, registry, job);
  if (!news) return null;
  if (await queuedBefore(queue, job, news.version)) return null;

  const targets = await visibleTargets(news.db, news.targets);
  if (targets.length === 0) return null;
  const follows = await news.db.follow.findMany({
    where: {
      OR: targets.map(({ kind, targetId }) => ({ kind, targetId })),
      device: { pushToken: { not: null } },
    },
    select: { deviceId: true },
    distinct: ['deviceId'],
    orderBy: { deviceId: 'asc' },
  });
  const requests: SendJob[] = [];
  for (let at = 0; at < follows.length; at += PHONES_PER_REQUEST) {
    const deviceIds = follows.slice(at, at + PHONES_PER_REQUEST).map((f) => f.deviceId);
    requests.push({
      ...{ news: job, version: news.version, deviceIds },
      provisional: news.match.provisional,
    });
  }
  await queue.addBulk(
    requests.map((data, i) => ({
      name: 'send',
      data,
      opts: pushJobOptions(sendJobId(job, news.version, i), retryMs),
    })),
  );
  return follows.length;
}

/**
 * BullMQ keeps the message of a failure in Redis, and the errors of Prisma can hold the
 * tokens of a query. So only text that is known to be safe leaves a job.
 */
async function safely<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof UnrecoverableError || err instanceof PushRequestError) throw err;
    throw new Error(describeFailure(err));
  }
}

async function receipts({ prisma, sender }: NotificationOptions, job: ReceiptsJob) {
  try {
    return `${await readReceipts(prisma, sender, job)} phone(s) without the app`;
  } catch (err) {
    if (err instanceof PushRequestError && err.outcome === 'never') {
      throw new UnrecoverableError(err.message);
    }
    throw err;
  }
}

/**
 * Starts the two workers behind the notifications: one takes what the API reports and
 * decides whom to tell, the other makes the requests to the push service. They log ids
 * and counts only, never a token or a player.
 */
export function startNotifications(opts: NotificationOptions): { close(): Promise<void> } {
  const log = opts.log ?? ((line: string): void => console.log(line));
  const { connection, prefix } = opts;
  const pushQueue = new Queue<PushJob>(PUSH_QUEUE, { connection, prefix });
  pushQueue.on('error', (err) => log(`push queue error: ${describeFailure(err)}`));

  const news = new Worker<NotifyJob, number | null>(
    NOTIFICATIONS_QUEUE,
    (job) => safely(announce(opts, pushQueue, job.data)),
    { connection, prefix, concurrency: 4 },
  );
  news.on('completed', (job, phones) => {
    log(`notification ${job.id ?? '?'} ${phones === null ? 'skipped' : `for ${phones} phone(s)`}`);
  });

  const pushes = new Worker<PushJob, string>(
    PUSH_QUEUE,
    (job) =>
      safely(
        job.name === 'receipts'
          ? receipts(opts, job.data as ReceiptsJob)
          : sendNews(opts, pushQueue, job as Job<SendJob>),
      ),
    {
      connection,
      prefix,
      concurrency: 4,
      limiter: { max: REQUESTS_PER_SECOND, duration: 1000 },
    },
  );
  pushes.on('completed', (job, outcome) => log(`push ${job.id ?? '?'}: ${outcome}`));

  for (const worker of [news, pushes] as Worker[]) {
    worker.on('failed', (job, err) => {
      const attempts = job?.attemptsMade ?? 0;
      // `safely` made the message safe, or it is BullMQ's own.
      log(`${worker.name} job ${job?.id ?? '?'} failed (attempt ${attempts}): ${err.message}`);
    });
    worker.on('error', (err) => log(`${worker.name} worker error: ${describeFailure(err)}`));
  }

  return {
    /** Takes no more jobs and waits for the running ones, which may still use the queue. */
    async close(): Promise<void> {
      await Promise.all([news.close(), pushes.close()]);
      await within(pushQueue.close(), CLOSE_DEADLINE_MS).catch(() => undefined);
    },
  };
}
