import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

describe('GET /health', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close();
  });

  it('reports ok for db and redis', async () => {
    app = await createApp(loadConfig());
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok', redis: 'ok' });
  });

  it('does not throw when dependencies are down', async () => {
    app = await createApp(
      loadConfig({
        ...process.env,
        DATABASE_URL: 'postgresql://x:x@127.0.0.1:1/none?connect_timeout=1',
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
      { retryStrategy: () => null }, // fail fast so Jest can exit
    );
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: 'down', redis: 'down' });
  });

  it('is not served under the /v1 prefix', async () => {
    app = await createApp(loadConfig());
    await request(app.getHttpServer()).get('/v1/health').expect(404);
  });

  it('limits CORS to WEB_ORIGIN', async () => {
    app = await createApp(loadConfig());
    const ok = await request(app.getHttpServer())
      .get('/health')
      .set('Origin', process.env.WEB_ORIGIN as string);
    expect(ok.headers['access-control-allow-origin']).toBe(process.env.WEB_ORIGIN);
    const bad = await request(app.getHttpServer()).get('/health').set('Origin', 'http://evil.test');
    // Pins the header to WEB_ORIGIN: browsers reject a mismatched origin.
    expect(bad.headers['access-control-allow-origin']).toBe(process.env.WEB_ORIGIN);
  });
});
