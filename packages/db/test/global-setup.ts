import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Reset the test database to the committed migrations and re-seed it, so the
 * suite is self-contained and repeatable.
 */
export default function setup(): void {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error('DATABASE_URL_TEST must be set');
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!dbName.includes('test')) {
    throw new Error(
      `Refusing to reset database "${dbName}": DATABASE_URL_TEST must name a test database`,
    );
  }
  const pkgRoot = resolve(__dirname, '..');
  execFileSync(
    resolve(pkgRoot, 'node_modules/.bin/prisma'),
    ['migrate', 'reset', '--force', '--skip-generate'],
    { cwd: pkgRoot, env: { ...process.env, DATABASE_URL: url }, stdio: 'inherit' },
  );
}
