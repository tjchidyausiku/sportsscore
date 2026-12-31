import { NOTIFICATIONS_QUEUE } from '@ss/jobs';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { TEST_QUEUE_PREFIX } from './prefix';

/**
 * Jest globalTeardown: every spec that scores a match queues notifications, which no
 * worker takes. Removes that one queue, under the prefix that only these tests use.
 */
export default async function teardown(): Promise<void> {
  const connection = new Redis(process.env.REDIS_URL ?? '', { maxRetriesPerRequest: null });
  const queue = new Queue(NOTIFICATIONS_QUEUE, { connection, prefix: TEST_QUEUE_PREFIX });
  await queue.obliterate({ force: true });
  await queue.close();
  connection.disconnect();
}
