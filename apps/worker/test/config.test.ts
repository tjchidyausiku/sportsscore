import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '../src/config';

const ok = { DATABASE_URL: 'postgresql://x/y', REDIS_URL: 'redis://localhost:6379' };

describe('worker config', () => {
  it('applies the defaults', () => {
    expect(loadWorkerConfig(ok)).toMatchObject({ QUEUE_PREFIX: 'ss', WORKER_HEALTH_PORT: 4100 });
  });

  it('reads QUEUE_PREFIX and WORKER_HEALTH_PORT', () => {
    expect(
      loadWorkerConfig({ ...ok, QUEUE_PREFIX: 'ss-x', WORKER_HEALTH_PORT: '4200' }),
    ).toMatchObject({
      QUEUE_PREFIX: 'ss-x',
      WORKER_HEALTH_PORT: 4200,
    });
  });

  it('fails fast, naming each missing variable', () => {
    expect(() => loadWorkerConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadWorkerConfig({})).toThrow(/REDIS_URL/);
    expect(() => loadWorkerConfig({ DATABASE_URL: 'postgresql://x/y' })).toThrow(/REDIS_URL/);
  });

  it('rejects a prefix BullMQ keys cannot use', () => {
    expect(() => loadWorkerConfig({ ...ok, QUEUE_PREFIX: 'a:b' })).toThrow(/QUEUE_PREFIX/);
  });
});
