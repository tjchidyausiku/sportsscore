import { assertSafeTestDatabaseUrl } from '@ss/db';

/**
 * The worker's tests write to a database, so they may only ever run against a
 * test database: DATABASE_URL_TEST must name one (and not be the dev database),
 * and DATABASE_URL, which the Prisma client reads, must be exactly that URL.
 * Throws otherwise; returns the database name.
 */
export function assertWorkerTestEnv(env: NodeJS.ProcessEnv, devUrl: string | undefined): string {
  const name = assertSafeTestDatabaseUrl(env.DATABASE_URL_TEST, devUrl);
  if (env.DATABASE_URL !== env.DATABASE_URL_TEST) {
    throw new Error('Refusing to run: DATABASE_URL must equal DATABASE_URL_TEST in worker tests');
  }
  return name;
}
