/**
 * Where the Playwright run's own servers listen, and the environment they get.
 * They are deliberately not the dev ports (:3000, :4000, :4100): another project
 * may own :4000, and a dev worker must never take e2e jobs.
 * Plain CommonJS so both playwright.config.ts / the specs and run-e2e.mjs
 * (which builds before any server starts) read one source.
 */
const WEB_URL = 'http://localhost:3100';
const API_PORT = 4200;
const API_URL = `http://localhost:${API_PORT}`;
const WORKER_HEALTH_PORT = 4210;
const WORKER_HEALTH_URL = `http://localhost:${WORKER_HEALTH_PORT}/health`;
/** BullMQ key prefix shared by the e2e API and worker, apart from the dev `ss` one. */
const E2E_QUEUE_PREFIX = 'ss-e2e';

/** Env for the build and for every server, so build and start never differ. */
const SERVER_ENV = {
  PORT: String(API_PORT),
  API_URL,
  WEB_ORIGIN: WEB_URL,
  QUEUE_PREFIX: E2E_QUEUE_PREFIX,
  WORKER_HEALTH_PORT: String(WORKER_HEALTH_PORT),
  NEXT_DIST_DIR: '.next-e2e',
  SITE_DOMAIN: new URL(WEB_URL).host,
  // Changes show on public sites almost at once.
  PUBLIC_CACHE_SECONDS: '1',
  // Uploads of a test run stay out of the dev folder (git-ignored; relative to the repo root).
  MEDIA_DIR: '.data/e2e-media',
  // Not a secret: a fake value shared by the e2e API and web servers.
  INTERNAL_API_TOKEN: 'e2e-fake-internal-api-token-000000000000',
};

module.exports = {
  WEB_URL,
  API_PORT,
  API_URL,
  WORKER_HEALTH_PORT,
  WORKER_HEALTH_URL,
  E2E_QUEUE_PREFIX,
  SERVER_ENV,
};
