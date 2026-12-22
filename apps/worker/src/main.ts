import { PrismaClient } from '@ss/db';
import { SPORTS } from '@ss/sports';
import Redis from 'ioredis';
import { loadWorkerConfig } from './config';
import { createHealthServer, redisReachable } from './health';
import { createStandingsWorker } from './worker';

const CLOSE_DEADLINE_MS = 5000;

async function bootstrap(): Promise<void> {
  const config = loadWorkerConfig();

  const prisma = new PrismaClient({ datasources: { db: { url: config.DATABASE_URL } } });
  // maxRetriesPerRequest: null is BullMQ's requirement for a worker connection.
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  connection.on('error', (err: Error) => console.error(`redis error: ${err.name}`));

  const worker = createStandingsWorker({
    connection,
    prefix: config.QUEUE_PREFIX,
    prisma,
    registry: SPORTS,
    concurrency: 4,
  });
  const server = createHealthServer(() => redisReachable(connection));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.WORKER_HEALTH_PORT, resolve);
  });
  console.log(
    `standings worker running (prefix ${config.QUEUE_PREFIX}); health on :${config.WORKER_HEALTH_PORT}`,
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
      // close() stops taking jobs and waits for the running ones to finish.
      await worker.close();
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
