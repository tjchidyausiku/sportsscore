import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@ss/db';
import { STANDINGS_QUEUE, standingsJobId, type StandingsJob } from '@ss/jobs';
import type { StandingsTables } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';
import { Queue, type Worker } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStandingsWorker } from '../src/worker';
import { addGoldenFootball, dropOrgs, seedDivision } from './seed';

// A prefix only this suite uses; only its own keys are ever deleted.
const PREFIX = `ss-worker-test-${randomUUID().slice(0, 8)}`;

async function deleteOwnKeys(redis: Redis): Promise<void> {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${PREFIX}:*`, 'COUNT', 200);
    cursor = next;
    if (keys.length > 0) await redis.del(...keys);
  } while (cursor !== '0');
}

describe('standings worker through a real BullMQ queue', () => {
  const base = new PrismaClient();
  const orgs: string[] = [];
  let redis: Redis;
  let queue: Queue<StandingsJob>;
  let workerConnection: Redis;
  let worker: Worker<StandingsJob, 'written' | 'skipped'>;

  beforeAll(async () => {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL must be set to run the queue test');
    redis = new Redis(url, { maxRetriesPerRequest: null });
    queue = new Queue<StandingsJob>(STANDINGS_QUEUE, { connection: redis, prefix: PREFIX });
    workerConnection = new Redis(url, { maxRetriesPerRequest: null });
    worker = createStandingsWorker({
      connection: workerConnection,
      prefix: PREFIX,
      prisma: base,
      registry: SPORTS,
      concurrency: 2,
      log: () => undefined,
    });
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    workerConnection.disconnect();
    await queue.close();
    await deleteOwnKeys(redis);
    redis.disconnect();
    await dropOrgs(base, orgs);
    await base.$disconnect();
  });

  it('writes the snapshot for an enqueued job', async () => {
    const s = await seedDivision(base, { teams: ['A', 'B', 'C', 'D'], version: 5 });
    orgs.push(s.orgId);
    await addGoldenFootball(base, s);
    const job: StandingsJob = { organisationId: s.orgId, divisionId: s.divisionId, version: 5 };
    await queue.add('compute', job, { jobId: standingsJobId(job), removeOnComplete: true });

    const deadline = Date.now() + 10_000;
    let snap = null;
    while (Date.now() < deadline) {
      snap = await base.standingsSnapshot.findUnique({ where: { divisionId: s.divisionId } });
      if (snap) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(snap?.sourceVersion).toBe(5);
    const t = snap?.tables as unknown as StandingsTables;
    expect(t.overall.map((r) => r.teamName)).toEqual(['A', 'B', 'C', 'D']);
  });
});
