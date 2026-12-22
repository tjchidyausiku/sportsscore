import { defineConfig, devices } from '@playwright/test';
import {
  API_PORT,
  API_URL,
  E2E_QUEUE_PREFIX,
  WEB_URL,
  WORKER_HEALTH_PORT,
  WORKER_HEALTH_URL,
} from './e2e/servers';

/**
 * The web app is tested as a production build (`next build && next start`) on
 * its own port and dist dir, so it never collides with a `next dev` on :3000
 * and the run reflects what ships (React dev-only debug payloads, which embed
 * server-side values in the page, are absent). WEB_ORIGIN is overridden to
 * match, since the session routes check the Origin header against it.
 *
 * Runs against the dev database (`sportsscore`): migrations are applied with
 * `migrate deploy` and the idempotent seed is re-run; nothing is reset. Each
 * run uses unique emails/slugs, so runs are repeatable.
 *
 * The run owns its servers: API :4200, worker health :4210, web :3100 (see
 * e2e/servers.ts), none of them reused (`reuseExistingServer: false`), so it
 * never attaches to whatever runs on a dev port such as :4000. API and worker
 * share their own BullMQ prefix (`ss-e2e`), so a dev worker never takes e2e
 * jobs. The values are set in each server's env; dotenv-cli never overrides
 * variables that are already set, so the root .env cannot change them.
 * The standings worker runs alongside the API: results queue a standings job,
 * and the table stays stale until the worker has recomputed it.
 */
const SERVER_ENV = {
  PORT: String(API_PORT),
  API_URL,
  WEB_ORIGIN: WEB_URL,
  QUEUE_PREFIX: E2E_QUEUE_PREFIX,
  WORKER_HEALTH_PORT: String(WORKER_HEALTH_PORT),
};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command:
        'pnpm --filter @ss/db db:deploy && pnpm --filter @ss/db db:seed && node e2e/build-for-e2e.mjs @ss/api && pnpm --filter @ss/api start',
      env: SERVER_ENV,
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'node e2e/build-for-e2e.mjs @ss/worker && pnpm --filter @ss/worker start',
      env: SERVER_ENV,
      url: WORKER_HEALTH_URL,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      // The libraries the web app uses are built through turbo; the app itself with
      // `next build` here, so NEXT_DIST_DIR reaches it (turbo would filter it out).
      command:
        'node e2e/build-for-e2e.mjs "@ss/web^..." && pnpm build && pnpm exec dotenv -e ../../.env -- next start -p 3100',
      env: { ...SERVER_ENV, NEXT_DIST_DIR: '.next-e2e' },
      url: `${WEB_URL}/en/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
