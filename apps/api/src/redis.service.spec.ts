import { boundedBackoff, defaultRedisOptions } from './redis.service';

describe('redis reconnect policy', () => {
  it('retries with a positive, growing, capped delay by default', () => {
    const retry = defaultRedisOptions().retryStrategy;
    expect(retry).toBe(boundedBackoff);
    expect(boundedBackoff(1)).toBeGreaterThan(0);
    expect(boundedBackoff(2)).toBeGreaterThan(boundedBackoff(1));
    expect(boundedBackoff(10)).toBe(2000);
    expect(boundedBackoff(1000)).toBe(2000);
  });
});
