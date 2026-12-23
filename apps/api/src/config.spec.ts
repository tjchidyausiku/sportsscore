import { resolve } from 'node:path';
import { loadConfig } from './config';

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
