import { PrismaClient } from '@ss/db';
import { STANDINGS_QUEUE, type StandingsJob } from '@ss/jobs';
import { SPORTS } from '@ss/sports';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { configWarning, loadWorkerConfig } from './config';
import { within } from './deadline';
import { createHealthServer, redisReachable } from './health';
import { startNotifications } from './notify/notify';
import { ExpoPushSender, LogPushSender } from './notify/push-sender';
import { startSweep, sweepStaleStandings } from './sweep';
import { createSweepEnqueue } from './sweep-queue';
import { createStandingsWorker } from './worker';

const CLOSE_DEADLINE_MS = 5000;

async function bootstrap(): Promise<void> {
  const config = loadWorkerConfig();
  const warning = configWarning(config);
  if (warning !== null) console.warn(`warning: ${warning}`);

  const prisma = new PrismaClient({ datasources: { db: { url: config.DATABASE_URL } } });
  // maxRetriesPerRequest: null is BullMQ's requirement for a worker connection.
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  connection.on('error', (err: Error) => console.error(`redis error: ${err.name}`));
  const connected = new Promise<void>((resolve) => connection.once('ready', () => resolve()));

  const worker = createStandingsWorker({
    connection,
    prefix: config.QUEUE_PREFIX,
    prisma,
    registry: SPORTS,
    concurrency: 4,
  });
  const log = (line: string): void => console.log(line);
  const notifications = startNotifications({
    connection,
    prefix: config.QUEUE_PREFIX,
    prisma,
    registry: SPORTS,
    sender:
      config.PUSH_PROVIDER === 'expo'
        ? new ExpoPushSender(fetch, config.EXPO_ACCESS_TOKEN)
        : new LogPushSender(log),
    project: config.EXPO_PROJECT,
    log,
  });
  const server = createHealthServer(() => redisReachable(connection));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.WORKER_HEALTH_PORT, resolve);
  });
  console.log(
    `worker running (prefix ${config.QUEUE_PREFIX}, push provider ${config.PUSH_PROVIDER}); health on :${config.WORKER_HEALTH_PORT}`,
  );

  const queue = new Queue<StandingsJob>(STANDINGS_QUEUE, {
    connection,
    prefix: config.QUEUE_PREFIX,
  });
  queue.on('error', (err) => console.error(`standings queue error: ${err.name}`));
  const enqueue = createSweepEnqueue(queue, log);
  const sweeper = startSweep(
    async () => {
      // The first sweep runs as soon as Redis is there; during a later outage it is skipped.
      await connected;
      if (!(await redisReachable(connection))) {
        log('standings sweep skipped: Redis is not reachable');
        return 0;
      }
      return sweepStaleStandings(prisma, enqueue);
    },
    config.STANDINGS_SWEEP_SECONDS * 1000,
    log,
  );

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: finishing running jobs, then shutting down`);
    const force = setTimeout(() => {
      console.error('shutdown timed out; exiting');
      process.exit(1);
    }, CLOSE_DEADLINE_MS * 4);
    force.unref();
    try {
      // A sweep waiting on an unreachable Redis must not hold up the shutdown.
      await within(sweeper.stop(), CLOSE_DEADLINE_MS).catch(() => undefined);
      // close() stops taking jobs and waits for the running ones to finish.
      await Promise.all([worker.close(), notifications.close()]);
      await within(queue.close(), CLOSE_DEADLINE_MS).catch(() => undefined);
      if (connection.status === 'ready') await connection.quit().catch(() => undefined);
      connection.disconnect();
      await prisma.$disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      process.exit(0);
    } catch (err) {
      console.error(`shutdown failed: ${err instanceof Error ? err.name : 'unknown error'}`);
      process.exit(1);
    }
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
