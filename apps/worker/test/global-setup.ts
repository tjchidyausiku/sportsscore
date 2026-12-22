import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { assertWorkerTestEnv } from './guard';

/**
 * Bring the test database up to the committed migrations (non-destructive:
 * `migrate deploy`; the @ss/db suite, which turbo runs first, resets it). The
 * guard runs first, so nothing is applied to a database that is not a test one.
 */
export default function setup(): void {
  assertWorkerTestEnv(process.env, process.env.SS_GUARD_DEV_DATABASE_URL);
  const dbPkg = resolve(__dirname, '../../../packages/db');
  execFileSync(resolve(dbPkg, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: dbPkg,
    env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST },
    stdio: 'inherit',
  });
}
