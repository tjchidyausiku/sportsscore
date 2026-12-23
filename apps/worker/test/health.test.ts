import type { AddressInfo } from 'node:net';
import Redis from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { createHealthServer, redisReachable } from '../src/health';

describe('health server', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await (closers.pop() as () => Promise<void>)();
  });

  async function serve(check: () => Promise<boolean>): Promise<string> {
    const server = createHealthServer(check);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('answers 200 {status: ok, redis: up} while Redis answers', async () => {
    const url = await serve(async () => true);
    const res = await fetch(`${url}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', redis: 'up' });
  });

  it('answers 503 when Redis is down, and 404 elsewhere', async () => {
    const url = await serve(async () => false);
    const res = await fetch(`${url}/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', redis: 'down' });
    expect((await fetch(`${url}/nope`)).status).toBe(404);
  });

  it('redisReachable gives up on a connection that never answers', async () => {
    const hung = {
      status: 'ready',
      ping: () => new Promise<string>(() => undefined),
    } as unknown as Redis;
    const started = Date.now();
    expect(await redisReachable(hung, 200)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('redisReachable is false at once for a connection that is not ready', async () => {
    const down = new Redis('redis://127.0.0.1:1', {
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
    down.on('error', () => undefined);
    closers.push(async () => down.disconnect());
    const started = Date.now();
    expect(await redisReachable(down, 1000)).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('redisReachable is true for the real Redis', async () => {
    const real = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });
    closers.push(async () => real.disconnect());
    await new Promise<void>((resolve) => real.once('ready', () => resolve()));
    expect(await redisReachable(real, 1000)).toBe(true);
  });
});
