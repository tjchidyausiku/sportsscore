// Builds one workspace package and everything it depends on, through turbo
// (so a clean checkout works), under a lock. Playwright starts its servers in
// parallel; without the lock two turbo runs could rewrite the same library's
// dist/ while the other server is already loading it. Usage: node build-for-e2e.mjs @ss/api
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const filter = process.argv[2];
if (!filter) throw new Error('usage: build-for-e2e.mjs <package>');

const lock = join(tmpdir(), 'ss-e2e-build.lock');
const STALE_MS = 10 * 60 * 1000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

for (;;) {
  try {
    mkdirSync(lock);
    break;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    try {
      if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmSync(lock, { recursive: true });
    } catch {
      // released meanwhile
    }
    sleep(500);
  }
}

try {
  const run = spawnSync('pnpm', ['-w', 'exec', 'turbo', 'run', 'build', `--filter=${filter}`], {
    stdio: 'inherit',
  });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(lock, { recursive: true, force: true });
}
