import { resolve } from 'node:path';
import { loadConfig, missingTokenWarning } from './config';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5433/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  SMTP_URL: 'smtp://localhost:1025',
  WEB_ORIGIN: 'http://localhost:3000',
};

describe('loadConfig', () => {
  it('throws listing every missing required key', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    for (const key of Object.keys(valid)) {
      expect(() => loadConfig({})).toThrow(new RegExp(key));
    }
  });

  it('returns typed config with default port 4000', () => {
    const cfg = loadConfig(valid);
    expect(cfg.PORT).toBe(4000);
    expect(cfg.WEB_ORIGIN).toBe('http://localhost:3000');
  });

  it('defaults MAIL_FROM and accepts an override', () => {
    expect(loadConfig(valid).MAIL_FROM).toBe('no-reply@sportsscore.local');
    expect(loadConfig({ ...valid, MAIL_FROM: 'Club <club@example.com>' }).MAIL_FROM).toBe(
      'Club <club@example.com>',
    );
  });

  it('defaults QUEUE_PREFIX to ss and accepts an override', () => {
    expect(loadConfig(valid).QUEUE_PREFIX).toBe('ss');
    expect(loadConfig({ ...valid, QUEUE_PREFIX: 'ss-test' }).QUEUE_PREFIX).toBe('ss-test');
  });

  it('rejects a QUEUE_PREFIX that is empty or has unsafe characters', () => {
    expect(() => loadConfig({ ...valid, QUEUE_PREFIX: '' })).toThrow(/QUEUE_PREFIX/);
    expect(() => loadConfig({ ...valid, QUEUE_PREFIX: 'a b*' })).toThrow(/QUEUE_PREFIX/);
  });

  it('keeps media in .data/media under the repo root, wherever it is started from', () => {
    const root = resolve(__dirname, '../../..');
    expect(loadConfig(valid).MEDIA_DIR).toBe(resolve(root, '.data/media'));
    expect(loadConfig({ ...valid, MEDIA_DIR: 'var/m' }).MEDIA_DIR).toBe(resolve(root, 'var/m'));
    expect(loadConfig({ ...valid, MEDIA_DIR: '/srv/media' }).MEDIA_DIR).toBe('/srv/media');
    expect(() => loadConfig({ ...valid, MEDIA_DIR: '' })).toThrow(/MEDIA_DIR/);
  });

  it('defaults the public API settings and accepts overrides', () => {
    expect(loadConfig(valid)).toMatchObject({
      PUBLIC_CACHE_SECONDS: 30,
      PUBLIC_RATE_LIMIT: 120,
      TRUST_PROXY: 0,
    });
    expect(
      loadConfig({
        ...valid,
        PUBLIC_CACHE_SECONDS: '1',
        PUBLIC_RATE_LIMIT: '5',
        TRUST_PROXY: '2',
      }),
    ).toMatchObject({ PUBLIC_CACHE_SECONDS: 1, PUBLIC_RATE_LIMIT: 5, TRUST_PROXY: 2 });
    for (const bad of [
      { PUBLIC_CACHE_SECONDS: '-1' },
      { PUBLIC_RATE_LIMIT: '0' },
      { PUBLIC_RATE_LIMIT: 'many' },
      { TRUST_PROXY: 'true' },
      { TRUST_PROXY: '-1' },
    ]) {
      expect(() => loadConfig({ ...valid, ...bad })).toThrow(Object.keys(bad)[0]);
    }
  });

  it('takes INTERNAL_API_TOKEN only when it is long enough, and empty as unset', () => {
    expect(loadConfig(valid).INTERNAL_API_TOKEN).toBeUndefined();
    expect(loadConfig({ ...valid, INTERNAL_API_TOKEN: '' }).INTERNAL_API_TOKEN).toBeUndefined();
    const token = 't'.repeat(32);
    expect(loadConfig({ ...valid, INTERNAL_API_TOKEN: token }).INTERNAL_API_TOKEN).toBe(token);
    // Too short, or not something an HTTP header can carry unchanged.
    for (const bad of ['t'.repeat(31), `${token} x`, `${token}\u00e9`]) {
      expect(() => loadConfig({ ...valid, INTERNAL_API_TOKEN: bad })).toThrow(/INTERNAL_API_TOKEN/);
    }
  });

  it('refuses the example INTERNAL_API_TOKEN anywhere but on this machine', () => {
    const example = { ...valid, INTERNAL_API_TOKEN: 'dev-internal-api-token-change-me-00000' };
    expect(loadConfig(example).INTERNAL_API_TOKEN).toBe(example.INTERNAL_API_TOKEN);
    const live = { ...example, WEB_ORIGIN: 'https://sports.example.com' };
    expect(() => loadConfig(live)).toThrow(/INTERNAL_API_TOKEN: .*\.env\.example/);
    expect(loadConfig({ ...live, INTERNAL_API_TOKEN: 'x'.repeat(32) }).WEB_ORIGIN).toBe(
      live.WEB_ORIGIN,
    );
  });

  it('warns of a missing INTERNAL_API_TOKEN anywhere but on this machine', () => {
    const live = { ...valid, WEB_ORIGIN: 'https://sports.example.com' };
    expect(missingTokenWarning(loadConfig(live))).toMatch(/INTERNAL_API_TOKEN/);
    expect(missingTokenWarning(loadConfig(valid))).toBeNull();
    const withToken = loadConfig({ ...live, INTERNAL_API_TOKEN: 'x'.repeat(32) });
    expect(missingTokenWarning(withToken)).toBeNull();
  });

  it('coerces PORT and rejects invalid values', () => {
    expect(loadConfig({ ...valid, PORT: '5000' }).PORT).toBe(5000);
    expect(() => loadConfig({ ...valid, PORT: 'abc' })).toThrow(/PORT/);
  });

  it('rejects JWT secrets shorter than 32 characters', () => {
    expect(() => loadConfig({ ...valid, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadConfig({ ...valid, JWT_REFRESH_SECRET: 'short' })).toThrow(
      /JWT_REFRESH_SECRET/,
    );
  });
});
