import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
import { assertSafeTestDatabaseUrl } from '../src/test-guard';

/** The dev DATABASE_URL from the repo-root .env (vitest.config may repoint process.env). */
function devDatabaseUrl(): string | undefined {
  try {
    return parse(readFileSync(resolve(__dirname, '../../../.env'))).DATABASE_URL;
  } catch {
    return undefined;
  }
}

/**
 * Reset the test database to the committed migrations and re-seed it, so the
 * suite is self-contained and repeatable.
 */
export default function setup(): void {
  const url = process.env.DATABASE_URL_TEST ?? '';
  assertSafeTestDatabaseUrl(url, devDatabaseUrl());
  const pkgRoot = resolve(__dirname, '..');
  execFileSync(
    resolve(pkgRoot, 'node_modules/.bin/prisma'),
    ['migrate', 'reset', '--force', '--skip-generate'],
    { cwd: pkgRoot, env: { ...process.env, DATABASE_URL: url }, stdio: 'inherit' },
  );
}
