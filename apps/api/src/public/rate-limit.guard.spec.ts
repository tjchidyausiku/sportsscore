import { HttpException, Logger, type ExecutionContext } from '@nestjs/common';
import type { AppConfig } from '../config';
import type { RedisService } from '../redis.service';
import { clientKey, RateLimitGuard } from './rate-limit.guard';

const TOKEN = 'unit-test-internal-token-0123456789';
const NOW = Date.UTC(2026, 6, 1, 12, 0, 18);
const MINUTE = Math.floor(NOW / 60_000);

type Exec = () => Promise<[Error | null, unknown][] | null>;

/** Counts in memory; `exec` can be replaced to misbehave. */
function fakeRedis(exec?: Exec) {
  const counts = new Map<string, number>();
  const expiries = new Map<string, number>();
  const multi = jest.fn(() => {
    let key = '';
    const chain = {
      incr: (k: string) => {
        key = k;
        return chain;
      },
      expire: (k: string, seconds: number) => {
        expiries.set(k, seconds);
        return chain;
      },
      exec:
        exec ??
        (() => {
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return Promise.resolve([
            [null, counts.get(key)],
            [null, 1],
          ]);
        }),
    };
    return chain;
  });
  return { redis: { multi } as unknown as RedisService, multi, counts, expiries };
}

function guard(redis: RedisService, token: string | undefined = TOKEN): RateLimitGuard {
  const config = { PUBLIC_RATE_LIMIT: 2, QUEUE_PREFIX: 'ss-unit', INTERNAL_API_TOKEN: token };
  return new RateLimitGuard(config as AppConfig, redis);
}

function call(ip: string | undefined, headers: Record<string, string> = {}) {
  const setHeader = jest.fn();
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => ({ ip, headers, socket: { remoteAddress: '192.0.2.9' } }),
      getResponse: () => ({ setHeader }),
    }),
  } as unknown as ExecutionContext;
  return { ctx, setHeader };
}

describe('clientKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:cb00:7107', '203.0.113.7'],
    ['0:0:0:0:0:ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%en0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
  ])('%s counts as %s', (address, key) => {
    expect(clientKey(address)).toBe(key);
  });

  it.each([undefined, '', 'nonsense', '1.2.3.4:5678', '1.2.3.4\r\nx', '::1]/'])(
    'has no key for %j',
    (address) => {
      expect(clientKey(address)).toBeNull();
    },
  );
});

describe('RateLimitGuard', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('allows the limit, then answers 429 with the seconds left in the minute', async () => {
    const { redis, expiries } = fakeRedis();
    const g = guard(redis);
    await expect(g.canActivate(call('203.0.113.7').ctx)).resolves.toBe(true);
    await expect(g.canActivate(call('203.0.113.7').ctx)).resolves.toBe(true);
    const third = call('203.0.113.7');
    const err = await g.canActivate(third.ctx).then(
      () => null,
      (e: unknown) => e as HttpException,
    );
    expect(err?.getStatus()).toBe(429);
    expect(err?.getResponse()).toEqual({ message: 'rate.limited' });
    expect(third.setHeader).toHaveBeenCalledWith('Retry-After', '42');
    expect([...expiries]).toEqual([[`ss-unit:rl:203.0.113.7:${MINUTE}`, 60]]);
    await expect(g.canActivate(call('203.0.113.8').ctx)).resolves.toBe(true);
  });

  it('counts one IPv6 network as one client', async () => {
    const { redis, counts } = fakeRedis();
    const g = guard(redis);
    await g.canActivate(call('2001:db8:1:2::1').ctx);
    await g.canActivate(call('2001:db8:1:2:ffff::2').ctx);
    await expect(g.canActivate(call('2001:db8:1:2::3').ctx)).rejects.toThrow(HttpException);
    expect([...counts.keys()]).toEqual([`ss-unit:rl:2001:db8:1:2::/64:${MINUTE}`]);
  });

  it('falls back to the connection when the forwarded address is not one', async () => {
    const { redis, counts } = fakeRedis();
    await guard(redis).canActivate(call('nonsense').ctx);
    expect([...counts.keys()]).toEqual([`ss-unit:rl:192.0.2.9:${MINUTE}`]);
  });

  it('does not count the web server', async () => {
    const { redis, multi } = fakeRedis();
    const { ctx } = call('203.0.113.7', { 'x-internal-token': TOKEN });
    await expect(guard(redis).canActivate(ctx)).resolves.toBe(true);
    expect(multi).not.toHaveBeenCalled();
  });

  it.each([
    ['a wrong token', TOKEN, TOKEN.replace('9', '8')],
    ['a longer token', TOKEN, `${TOKEN}x`],
    ['an empty header', TOKEN, ''],
    ['an empty header with no token set', undefined, ''],
    ['the word undefined with no token set', undefined, 'undefined'],
  ])('counts %s', async (_label, configured, sent) => {
    const { redis, multi } = fakeRedis();
    const config = { PUBLIC_RATE_LIMIT: 2, QUEUE_PREFIX: 'p', INTERNAL_API_TOKEN: configured };
    const { ctx } = call('203.0.113.7', { 'x-internal-token': sent });
    await new RateLimitGuard(config as AppConfig, redis).canActivate(ctx);
    expect(multi).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Exec]>([
    ['never answers', () => new Promise(() => undefined)],
    ['is down', () => Promise.reject(new Error('Connection is closed.'))],
    ['refuses the command', () => Promise.resolve([[new Error('READONLY'), undefined]])],
    ['drops the transaction', () => Promise.resolve(null)],
  ])('allows the request, soon, when Redis %s, and says so once', async (_label, exec) => {
    const started = performance.now();
    const g = guard(fakeRedis(exec).redis);
    for (let i = 0; i < 4; i++) {
      await expect(g.canActivate(call('203.0.113.7').ctx)).resolves.toBe(true);
    }
    expect(performance.now() - started).toBeLessThan(2500);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
