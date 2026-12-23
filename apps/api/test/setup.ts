import { execFileSync } from 'node:child_process';
import { delimiter, resolve } from 'node:path';
import { assertSafeTestDatabaseUrl } from '@ss/db';

/**
 * Jest globalSetup: reset the test database to the committed migrations and
 * seed it (migrate reset runs the @ss/db seed), once per run.
 */
export default function setup(): void {
  const url = process.env.DATABASE_URL_TEST ?? '';
  assertSafeTestDatabaseUrl(url, process.env.DATABASE_URL);
  const dbPkg = resolve(__dirname, '../../../packages/db');
  execFileSync(
    resolve(dbPkg, 'node_modules/.bin/prisma'),
    ['migrate', 'reset', '--force', '--skip-generate'],
    {
      cwd: dbPkg,
      env: {
        ...process.env,
        DATABASE_URL: url,
        // the seed command is `tsx ...`, resolved from @ss/db's bin dir
        PATH: `${resolve(dbPkg, 'node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
      },
      stdio: 'inherit',
    },
  );
}
