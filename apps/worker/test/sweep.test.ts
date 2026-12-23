import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@ss/db';
import { STANDINGS_QUEUE, type StandingsJob } from '@ss/jobs';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startSweep, sweepStaleStandings } from '../src/sweep';
import { createSweepEnqueue } from '../src/sweep-queue';
import { deleteOwnKeys } from './redis-keys';
import { dropOrgs, seedDivision, type Seeded } from './seed';

// A prefix only this suite uses; only its own keys are ever deleted. No worker reads it.
const PREFIX = `ss-worker-test-${randomUUID().slice(0, 8)}`;

describe('sweepStaleStandings', () => {
  const base = new PrismaClient();
  const orgs: string[] = [];
  /** Divisions 1, 2 and 4 are stale; 3 has a current table. */
  let seeded: Seeded[];
  let stale: StandingsJob[];
  let ids: Set<string>;

  const own = (jobs: StandingsJob[]): StandingsJob[] =>
    jobs
      .filter((j) => ids.has(j.divisionId))
      .sort((a, b) => a.divisionId.localeCompare(b.divisionId));

  const seed = async (version: number, snapshotVersion?: number): Promise<Seeded> => {
    const s = await seedDivision(base, { version });
    orgs.push(s.orgId);
    if (snapshotVersion !== undefined) {
      await base.standingsSnapshot.create({
        data: {
          organisationId: s.orgId,
          divisionId: s.divisionId,
          sourceVersion: snapshotVersion,
          tables: {},
          computedAt: new Date(),
        },
      });
    }
    return s;
  };

  beforeAll(async () => {
    seeded = [await seed(0), await seed(3, 1), await seed(3, 3), await seed(2)];
    ids = new Set(seeded.map((s) => s.divisionId));
    const job = (i: number, version: number): StandingsJob => ({
      organisationId: (seeded[i] as Seeded).orgId,
      divisionId: (seeded[i] as Seeded).divisionId,
      version,
    });
    stale = own([job(0, 0), job(1, 3), job(3, 2)]);
  });

  afterAll(async () => {
    await dropOrgs(base, orgs);
    await base.$disconnect();
  });

  it('queues exactly the divisions whose table is missing or behind', async () => {
    const enqueue = vi.fn(async (_job: StandingsJob) => undefined);
    const queued = await sweepStaleStandings(base, enqueue);
    expect(own(enqueue.mock.calls.map(([j]) => j))).toEqual(stale);
    expect(queued).toBe(enqueue.mock.calls.length);
  });

  it('pages through more divisions than one page', async () => {
    const jobs: StandingsJob[] = [];
    const queued = await sweepStaleStandings(base, async (j) => void jobs.push(j), 2);
    expect(own(jobs)).toEqual(stale);
    expect(queued).toBe(jobs.length);
  });

  it('one failing enqueue does not stop the rest', async () => {
    const tried: StandingsJob[] = [];
    const bad = (stale[0] as StandingsJob).divisionId;
    const queued = await sweepStaleStandings(
      base,
      async (j) => {
        tried.push(j);
        if (j.divisionId === bad) throw new Error('boom');
      },
      1,
    );
    expect(own(tried)).toEqual(stale);
    expect(queued).toBe(tried.length - 1);
  });
});

describe('startSweep', () => {
  afterEach(() => vi.useRealTimers());

  it('runs at once, never overlaps itself, and stop waits for the running sweep', async () => {
    vi.useFakeTimers();
    let finish: (n: number) => void = () => undefined;
    const run = vi.fn(() => new Promise<number>((resolve) => (finish = resolve)));
    const log = vi.fn();
    const sweeper = startSweep(run, 1000, log);
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    finish(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith('standings sweep queued 2 job(s)');

    let stopped = false;
    const stopping = sweeper.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).toBe(false);
    finish(0);
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('logs a failed sweep by name only and keeps going', async () => {
    vi.useFakeTimers();
    const run = vi.fn(async (): Promise<number> => {
      throw new TypeError('secret player name');
    });
    const log = vi.fn();
    const sweeper = startSweep(run, 1000, log);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith('standings sweep failed: TypeError');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    await sweeper.stop();
  });
});

describe('sweep into a real BullMQ queue', () => {
  const base = new PrismaClient();
  const orgs: string[] = [];
  let redis: Redis;
  let queue: Queue<StandingsJob>;

  beforeAll(() => {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL must be set to run the sweep test');
    redis = new Redis(url, { maxRetriesPerRequest: null });
    queue = new Queue<StandingsJob>(STANDINGS_QUEUE, { connection: redis, prefix: PREFIX });
  });

  afterAll(async () => {
    await queue.close();
    await deleteOwnKeys(redis, PREFIX);
    redis.disconnect();
    await dropOrgs(base, orgs);
    await base.$disconnect();
  });

  it('queueing the same version twice makes one job', async () => {
    for (const version of [0, 1, 2]) orgs.push((await seedDivision(base, { version })).orgId);
    const enqueue = createSweepEnqueue(queue, () => undefined);
    await sweepStaleStandings(base, enqueue);
    await sweepStaleStandings(base, enqueue);
    const jobs = await queue.getJobs(['waiting']);
    const mine = jobs.filter((j) => orgs.includes(j.data.organisationId));
    expect(mine).toHaveLength(3);
    expect(mine[0]?.opts).toMatchObject({ attempts: 3, removeOnComplete: true });
  });
});

describe('createSweepEnqueue', () => {
  const job: StandingsJob = { organisationId: 'o1', divisionId: 'd1', version: 4 };

  it('gives up on a queue that never answers, logging ids and the error name', async () => {
    const add = vi.fn(() => new Promise<never>(() => undefined));
    const log = vi.fn();
    const enqueue = createSweepEnqueue({ add }, log, 50);
    await expect(enqueue(job)).rejects.toMatchObject({ name: 'DeadlineError' });
    expect(log).toHaveBeenCalledWith(
      'standings sweep could not queue division d1 org o1: DeadlineError',
    );
  });
});
