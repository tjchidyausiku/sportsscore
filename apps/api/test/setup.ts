import { execFileSync } from 'node:child_process';
import { delimiter, resolve } from 'node:path';

/**
 * Jest globalSetup: reset the test database to the committed migrations and
 * seed it (migrate reset runs the @ss/db seed), once per run.
 */
export default function setup(): void {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error('DATABASE_URL_TEST must be set');
  if (url === process.env.DATABASE_URL) {
    throw new Error('Refusing to reset: DATABASE_URL_TEST equals DATABASE_URL');
  }
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!/(^|_)test($|_)/.test(dbName)) {
    throw new Error(
      `Refusing to reset database "${dbName}": DATABASE_URL_TEST must name a test database`,
    );
  }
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
