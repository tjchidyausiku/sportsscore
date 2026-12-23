import { createServer, type AddressInfo, type Socket } from 'node:net';
import { Logger } from '@nestjs/common';
import type { AppConfig } from '../config';
import { LiveSubscription } from './live-subscription';

async function until(check: () => boolean, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('LiveSubscription', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => (warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation()));
  afterEach(() => jest.restoreAllMocks());

  it('asks again on the same connection when Redis refuses, and says so once', async () => {
    let asked = 0;
    let connections = 0;
    const links: Socket[] = [];
    // As much of Redis as it takes to refuse two subscriptions.
    const server = createServer((link) => {
      connections++;
      links.push(link);
      link.on('error', () => undefined);
      link.on('data', (data) => {
        const text = data.toString().toLowerCase();
        if (text.includes('info')) link.write('$15\r\nredis_version:7\r\n');
        if (!text.includes('subscribe')) return;
        asked++;
        link.write(
          asked < 3
            ? '-NOPERM no access to this channel\r\n'
            : '*3\r\n$9\r\nsubscribe\r\n$7\r\nss:live\r\n:1\r\n',
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const onSubscribed = jest.fn();
    const config = { REDIS_URL: `redis://127.0.0.1:${port}`, QUEUE_PREFIX: 'ss' } as AppConfig;
    const subscription = new LiveSubscription(config, () => undefined, onSubscribed);
    try {
      subscription.open();
      await until(() => onSubscribed.mock.calls.length > 0);
      expect([asked, connections]).toEqual([3, 1]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain('NOPERM');
    } finally {
      subscription.close();
      for (const link of links) link.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('says once that Redis cannot be reached, and stops trying when closed', async () => {
    const config = { REDIS_URL: 'redis://127.0.0.1:1', QUEUE_PREFIX: 'ss' } as AppConfig;
    const subscription = new LiveSubscription(config, () => undefined, jest.fn());
    try {
      subscription.open();
      await until(() => warn.mock.calls.length > 0);
      // Long enough for the next attempts.
      await new Promise((r) => setTimeout(r, 700));
    } finally {
      subscription.close();
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('ECONNREFUSED');
  });
});
