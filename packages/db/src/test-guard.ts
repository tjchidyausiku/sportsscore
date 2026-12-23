/**
 * Guard for test setups that reset a database (`prisma migrate reset`).
 * Shared by @ss/db's vitest globalSetup and the API's jest globalSetup, so both
 * refuse the same unsafe URLs. Pure: no Prisma import.
 */

/** A `test` word in the database name: `sportsscore_test`, `test_x`, `test`. */
const TEST_DB_NAME = /(^|_)test($|_)/;

function identity(url: URL): string {
  const port = url.port || '5432';
  return `${url.hostname.toLowerCase()}:${port}${url.pathname}`;
}

function parse(url: string, name: string): URL {
  try {
    return new URL(url);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
}

/**
 * Throws unless `testUrl` names a test database (`(^|_)test($|_)`) that is not
 * the dev database `devUrl` (same host, port and database name, regardless of
 * credentials or query). Returns the database name.
 */
export function assertSafeTestDatabaseUrl(testUrl: string | undefined, devUrl?: string): string {
  if (!testUrl) throw new Error('DATABASE_URL_TEST must be set');
  const test = parse(testUrl, 'DATABASE_URL_TEST');
  const dbName = decodeURIComponent(test.pathname.replace(/^\//, ''));
  if (devUrl && identity(test) === identity(parse(devUrl, 'DATABASE_URL'))) {
    throw new Error('Refusing to reset: DATABASE_URL_TEST equals DATABASE_URL');
  }
  if (!TEST_DB_NAME.test(dbName)) {
    throw new Error(
      `Refusing to reset database "${dbName}": DATABASE_URL_TEST must name a test database`,
    );
  }
  return dbName;
}
