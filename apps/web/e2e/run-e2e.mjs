// The `test:e2e` script. First it builds everything the e2e servers run, once,
// before Playwright starts any of them (Playwright starts its webServers before
// globalSetup, so the build cannot live in the config). One turbo run builds the API, the worker and
// the web app's libraries; then the web app gets its production build into
// .next-e2e. The servers' commands only start what is already built. Then it runs
// `playwright test` with the remaining CLI arguments (a leading `--` from
// `pnpm test:e2e -- some.spec.ts` is dropped, or Playwright would ignore the filter).
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const { SERVER_ENV } = createRequire(import.meta.url)('./servers.cjs');

function run(args, env = {}) {
  const r = spawnSync('pnpm', args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run([
  '-w',
  'exec',
  'turbo',
  'run',
  'build',
  '--filter=@ss/api',
  '--filter=@ss/worker',
  '--filter=@ss/web^...',
]);
// The same env the web server starts with.
run(['build'], SERVER_ENV);

const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
// Playwright runs directly (not through `pnpm exec`), so an interrupt reaches it and it stops its servers.
const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
const child = spawn(process.execPath, [cli, 'test', ...args], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
