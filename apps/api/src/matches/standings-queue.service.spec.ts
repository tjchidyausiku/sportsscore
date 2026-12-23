import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { loadConfig } from '../config';
import { StandingsQueueService } from './standings-queue.service';

const job = { organisationId: 'o1', divisionId: 'd1', version: 1 };

function serviceFor(redisUrl: string): StandingsQueueService {
  return new StandingsQueueService(
    loadConfig({
      DATABASE_URL: 'postgresql://u:p@localhost:5433/db',
      REDIS_URL: redisUrl,
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      SMTP_URL: 'smtp://localhost:1025',
      WEB_ORIGIN: 'http://localhost:3000',
      QUEUE_PREFIX: 'ss-unit-unreachable',
    }),
  );
}

/**
 * Shuts the service down and returns the delays of the timers it started that would still
 * keep the process (or a Jest worker) alive 300 ms later.
 */
async function timersLeftByClosing(service: StandingsQueueService): Promise<unknown[]> {
  const spy = jest.spyOn(global, 'setTimeout');
  await service.onModuleDestroy();
  const started = spy.mock.results.map((result, i) => ({
    timer: result.value as NodeJS.Timeout & { _destroyed: boolean },
    delay: spy.mock.calls[i]?.[1],
  }));
  spy.mockRestore();
  await new Promise((resolve) => setTimeout(resolve, 300));
  return started.filter(({ timer }) => timer.hasRef() && !timer._destroyed).map((t) => t.delay);
}

describe('StandingsQueueService with Redis down', () => {
  jest.setTimeout(15000);
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('returns within 2 seconds without throwing when the connection is refused', async () => {
    const service = serviceFor('redis://127.0.0.1:1');
    const started = Date.now();
    await expect(service.enqueue(job)).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('standings-d1-1 not queued'));
    const closing = Date.now();
    await service.onModuleDestroy();
    expect(Date.now() - closing).toBeLessThan(3000);
  });

  it('leaves no timer running after it is closed while the connection is refused', async () => {
    const service = serviceFor('redis://127.0.0.1:1');
    await service.enqueue(job);
    expect(await timersLeftByClosing(service)).toEqual([]);
  });

  it('returns within 2 seconds when the server accepts connections but never answers', async () => {
    const sockets: { destroy(): void }[] = [];
    const server: Server = createServer((s) => sockets.push(s));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const service = serviceFor(`redis://127.0.0.1:${port}`);
    try {
      for (let i = 0; i < 3; i++) {
        const started = Date.now();
        await expect(service.enqueue(job)).resolves.toBeUndefined();
        expect(Date.now() - started).toBeLessThan(2000);
      }
      const closing = Date.now();
      await service.onModuleDestroy();
      expect(Date.now() - closing).toBeLessThan(3000);
    } finally {
      sockets.forEach((s) => s.destroy());
      await new Promise((r) => server.close(r));
    }
  });
});
