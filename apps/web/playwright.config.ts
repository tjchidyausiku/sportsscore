import { defineConfig, devices } from '@playwright/test';

/**
 * The web app is tested as a production build (`next build && next start`) on
 * its own port and dist dir, so it never collides with a `next dev` on :3000
 * and the run reflects what ships (React dev-only debug payloads, which embed
 * server-side values in the page, are absent). WEB_ORIGIN is overridden to
 * match, since the session routes check the Origin header against it.
 */
const WEB_URL = 'http://localhost:3100';
const API_URL = 'http://localhost:4000';
const WORKER_HEALTH_URL = 'http://localhost:4100/health';

/**
 * Runs against the dev database (`sportsscore`): migrations are applied with
 * `migrate deploy` and the idempotent seed is re-run; nothing is reset. Each
 * run uses unique emails/slugs, so runs are repeatable.
 * An already-running API on :4000 or worker on :4100 is reused outside CI.
 * The standings worker runs alongside the API: results queue a standings job,
 * and the table stays stale until the worker has recomputed it.
 */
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
        'pnpm --filter @ss/db db:deploy && pnpm --filter @ss/db db:seed && pnpm --filter @ss/api build && pnpm --filter @ss/api start',
      url: `${API_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'pnpm --filter @ss/worker build && pnpm --filter @ss/worker start',
      url: WORKER_HEALTH_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: 'pnpm build && pnpm exec dotenv -e ../../.env -- next start -p 3100',
      env: { WEB_ORIGIN: WEB_URL, NEXT_DIST_DIR: '.next-e2e' },
      url: `${WEB_URL}/en/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
