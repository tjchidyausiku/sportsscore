import { describe, expect, it } from 'vitest';
import { configWarning, loadWorkerConfig } from '../src/config';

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

  it('sweeps every 300 seconds unless STANDINGS_SWEEP_SECONDS says otherwise', () => {
    expect(loadWorkerConfig(ok).STANDINGS_SWEEP_SECONDS).toBe(300);
    expect(loadWorkerConfig({ ...ok, STANDINGS_SWEEP_SECONDS: '60' }).STANDINGS_SWEEP_SECONDS).toBe(
      60,
    );
    expect(() => loadWorkerConfig({ ...ok, STANDINGS_SWEEP_SECONDS: '0' })).toThrow(
      /STANDINGS_SWEEP_SECONDS/,
    );
  });

  it('only logs notifications unless PUSH_PROVIDER says expo', () => {
    expect(loadWorkerConfig(ok).PUSH_PROVIDER).toBe('log');
    expect(loadWorkerConfig({ ...ok, PUSH_PROVIDER: 'expo' }).PUSH_PROVIDER).toBe('expo');
    expect(() => loadWorkerConfig({ ...ok, PUSH_PROVIDER: 'other' })).toThrow(/PUSH_PROVIDER/);
  });

  it('takes an optional EXPO_ACCESS_TOKEN, and never repeats a bad one', () => {
    expect(loadWorkerConfig(ok).EXPO_ACCESS_TOKEN).toBeUndefined();
    expect(loadWorkerConfig({ ...ok, EXPO_ACCESS_TOKEN: '' }).EXPO_ACCESS_TOKEN).toBeUndefined();
    expect(loadWorkerConfig({ ...ok, EXPO_ACCESS_TOKEN: 'abc' }).EXPO_ACCESS_TOKEN).toBe('abc');
    const bad = () => loadWorkerConfig({ ...ok, EXPO_ACCESS_TOKEN: 'two words' });
    expect(bad).toThrow(/EXPO_ACCESS_TOKEN/);
    expect(bad).not.toThrow(/two words/);
  });

  it('takes an optional EXPO_PROJECT, as @owner/app', () => {
    expect(loadWorkerConfig({ ...ok, EXPO_PROJECT: '' }).EXPO_PROJECT).toBeUndefined();
    expect(loadWorkerConfig({ ...ok, EXPO_PROJECT: '@club/scores' }).EXPO_PROJECT).toBe(
      '@club/scores',
    );
    expect(() => loadWorkerConfig({ ...ok, EXPO_PROJECT: 'scores' })).toThrow(/EXPO_PROJECT/);
  });

  it('warns of expo without EXPO_PROJECT, and of nothing else', () => {
    const warningOf = (env: object) => configWarning(loadWorkerConfig({ ...ok, ...env }));
    expect(warningOf({ PUSH_PROVIDER: 'expo' })).toMatch(/EXPO_PROJECT/);
    expect(warningOf({ PUSH_PROVIDER: 'expo', EXPO_PROJECT: '@club/scores' })).toBeNull();
    expect(warningOf({})).toBeNull();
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
