import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config, parse } from 'dotenv';
import { defineConfig } from 'vitest/config';

const rootEnv = resolve(__dirname, '../../.env');

// Load repo-root .env without overriding vars already set (e.g. by CI).
config({ path: rootEnv });

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl) {
  throw new Error('DATABASE_URL_TEST must be set to run @ss/worker tests');
}

/** The dev DATABASE_URL (from the environment or the root .env), so the guard can refuse it. */
function devUrl(): string | undefined {
  if (process.env.DATABASE_URL && process.env.DATABASE_URL !== testUrl)
    return process.env.DATABASE_URL;
  try {
    return parse(readFileSync(rootEnv)).DATABASE_URL;
  } catch {
    return undefined;
  }
}

const dev = devUrl();
if (dev) process.env.SS_GUARD_DEV_DATABASE_URL = dev;
// Everything below this line, including the main process's global setup, sees only the test database.
process.env.DATABASE_URL = testUrl;

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup.ts'],
    // Tests always talk to the test database, never the dev database.
    env: { DATABASE_URL: testUrl },
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
