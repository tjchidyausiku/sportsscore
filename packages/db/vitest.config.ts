import { resolve } from 'node:path';
import { config } from 'dotenv';
import { defineConfig } from 'vitest/config';

// Load repo-root .env without overriding vars already set (e.g. by CI).
config({ path: resolve(__dirname, '../../.env') });

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl) {
  throw new Error('DATABASE_URL_TEST must be set to run @ss/db tests');
}

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // Tests always talk to the test database, never the dev database.
    env: { DATABASE_URL: testUrl },
    fileParallelism: false,
  },
});
