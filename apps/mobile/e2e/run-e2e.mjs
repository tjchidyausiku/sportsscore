// `pnpm e2e:ios` and `pnpm e2e:android`: builds the app for a server of its own, starts that
// server (the API on :4300 and a worker, on the dev database) and plays the Maestro flows.
// See docs/local-setup.md. The flows ask for what only the script can do, such as stopping the
// API, through the small server in `listen`.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect, parseArgs } from 'node:util';
import * as platforms from './platforms.mjs';

const HELP = `node e2e/run-e2e.mjs ios|android [options] [flow...]
node e2e/run-e2e.mjs dry-run
  plays the match of two-teams without the app: no simulator, no Maestro
options:
  --device <id>   the simulator or emulator to use (or E2E_DEVICE)
  --build-only    only build the app
  --skip-build    use what the last run built`;

const APP = resolve(import.meta.dirname, '..');
const ROOT = resolve(APP, '../..');
/** Git-ignored: logs, Maestro's screenshots, and what Xcode builds. */
const OUT = join(ROOT, '.data/e2e-mobile');
const LOGS = join(OUT, 'logs');
/** What was played, step by step, written as it happens: a run that is killed leaves it too. */
const PLAY = join(LOGS, 'play.log');

const API_PORT = 4300;
const WORKER_PORT = 4310;
const API_URL = `http://localhost:${API_PORT}`;
/** Catches the API's e-mails. As in seed.mjs, which is not loaded before the build. */
const MAILPIT = 'http://localhost:8025';
const SERVER_ENV = {
  PORT: String(API_PORT),
  API_URL,
  WORKER_HEALTH_PORT: String(WORKER_PORT),
  // Apart from the dev queues and those of the website's tests.
  QUEUE_PREFIX: 'ss-e2e-mobile',
  MEDIA_DIR: '.data/e2e-media',
  PUBLIC_CACHE_SECONDS: '1',
  // Never `expo`: nothing here may send a notification.
  PUSH_PROVIDER: 'log',
};

let interrupted = false;
/** How to put things back, the last first. Each runs once. */
const undos = [];
function undo(task) {
  if (interrupted) throw new Error('interrupted');
  let done = null;
  const once = () => (done ??= Promise.resolve().then(task));
  undos.push(once);
  return once;
}
async function putBack() {
  for (let task = undos.pop(); task; task = undos.pop()) {
    await task().catch((err) => console.error(`could not tidy up: ${err.message}`));
  }
}

/** What runs, by its own process group: Ctrl-C reaches only this script, which then stops all. */
const running = new Set();
function start(command, args, { cwd = ROOT, env = {}, stdio = 'inherit', tidying = false } = {}) {
  if (interrupted && !tidying) throw new Error('interrupted');
  const [out, err] = Array.isArray(stdio) ? stdio : [stdio, stdio];
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', out, err],
    detached: true,
  });
  // What tidies up is left to finish.
  if (!tidying) running.add(child);
  child.ended = new Promise((settle) => {
    const end = (how) => {
      running.delete(child);
      settle(how);
    };
    child.once('error', (err) => end(err.message));
    child.once('close', (code, signal) => end(code === 0 ? null : `ended with ${signal ?? code}`));
  });
  return child;
}
async function stop(child) {
  if (!running.has(child)) return;
  const kill = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // Already gone.
    }
  };
  kill('SIGTERM');
  const force = setTimeout(() => kill('SIGKILL'), 10_000);
  await child.ended;
  clearTimeout(force);
}

async function run(command, args, options) {
  const problem = await start(command, args, options).ended;
  if (problem) throw new Error(`${command} ${args[0]}: ${problem}`);
}
async function read(command, args, { tidying } = {}) {
  const child = start(command, args, { stdio: ['pipe', 'pipe'], tidying });
  let [text, complaint] = ['', ''];
  child.stdout?.setEncoding('utf8').on('data', (more) => (text += more));
  child.stderr?.setEncoding('utf8').on('data', (more) => (complaint += more));
  const problem = await child.ended;
  if (problem) throw new Error(`${command} ${args[0]}: ${problem}\n${complaint}`.trimEnd());
  return text;
}
/** For `undo`: also runs after Ctrl-C. */
const tidy = (command, args) => read(command, args, { tidying: true });

const isOpen = (port, host) =>
  new Promise((settle) => {
    const socket = connect({ port, host });
    const end = (open) => {
      socket.destroy();
      settle(open);
    };
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
async function checkPorts() {
  for (const port of [API_PORT, WORKER_PORT]) {
    if ((await isOpen(port, '127.0.0.1')) || (await isOpen(port, '::1'))) {
      throw new Error(`another program uses port ${port}; it is left alone, so stop it first`);
    }
  }
}

let isLogged = true;
/**
 * On the terminal and in the play log. That log is only for reading later: without it, the run
 * goes on, and still puts everything back at its end.
 */
function show(text) {
  process.stdout.write(text);
  if (!isLogged) return;
  try {
    appendFileSync(PLAY, text);
  } catch (err) {
    isLogged = false;
    console.error(`the play log ends here, as it could not be written: ${err.message}`);
  }
}
/** A line of our own, with the time: Maestro's steps have none. */
const mark = (text) => show(`[${new Date().toTimeString().slice(0, 8)}] ${text}\n`);

/** Like `run`, and what the command says is in the play log too. */
async function play(command, args) {
  const child = start(command, args, { stdio: ['pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream?.setEncoding('utf8').on('data', show);
  const problem = await child.ended;
  if (problem) throw new Error(`${command}: ${problem}`);
}

/** How a match stands, for a failure. It never fails or hangs itself, which would hide that one. */
async function standing(describe) {
  const late = sleep(15_000, 'unknown: no answer in 15 s', { ref: false });
  const told = Promise.resolve()
    .then(describe)
    .catch((why) => `unknown: ${why.message}`);
  return Promise.race([told, late]);
}

/** One of our servers. It writes to a log file, and is ready when `/health` says so. */
function server(name, port) {
  const log = openSync(join(LOGS, `${name}.log`), 'a');
  let child = null;
  const halt = async () => {
    if (child) await stop(child);
    child = null;
  };
  undo(halt);
  return {
    stop: halt,
    async start() {
      if (child) return;
      child = start(process.execPath, ['dist/main.js'], {
        cwd: join(ROOT, 'apps', name),
        env: SERVER_ENV,
        stdio: [log, log],
      });
      const until = Date.now() + 60_000;
      const healthy = () =>
        fetch(`http://localhost:${port}/health`).then(
          (res) => res.ok,
          () => false,
        );
      // An answer does not count when ours has ended: then another program gave it.
      while (!((await healthy()) && running.has(child))) {
        if (!running.has(child) || Date.now() > until) {
          throw new Error(`the ${name} did not start: see ${LOGS}/${name}.log`);
        }
        await sleep(200);
      }
    },
  };
}

/** Lets the flows ask for these things, and nothing else. Only this computer reaches it. */
async function listen(actions) {
  const http = createServer((req, res) => {
    const action = req.method === 'POST' && actions.get(req.url.slice(1));
    const answer = (status, text) => res.writeHead(status).end(text);
    if (!action) return answer(404, 'no such action');
    action().then(
      (said) => answer(200, said),
      (err) => {
        mark(`${req.url.slice(1)} failed: ${inspect(err)}`);
        answer(500, err.message);
      },
    );
  });
  await new Promise((ready, fail) => http.once('error', fail).listen(0, '127.0.0.1', ready));
  undo(() => {
    http.close();
    http.closeAllConnections();
  });
  return `http://127.0.0.1:${http.address().port}`;
}

/**
 * What each flow needs, what it may ask for, and what it must have asked for to count.
 * `describe`: how its match stands, for a step that failed.
 */
const FLOWS = {
  async 'score-offline'({ matchToScore }, api) {
    const match = await matchToScore(API_URL);
    return {
      env: { SCORE_EMAIL: match.email, SCORE_PASSWORD: match.password },
      must: ['stop-api', 'start-api', 'check-result'],
      actions: {
        'stop-api': api.stop,
        'start-api': api.start,
        'check-result': match.check,
      },
    };
  },
  async 'two-teams'({ matchForTwoTeams }) {
    const match = await matchForTwoTeams(API_URL);
    undo(match.close);
    return {
      match,
      env: { TWO_EMAIL: match.email, TWO_PASSWORD: match.password },
      must: Object.keys(match.actions),
      describe: match.describe,
      actions: match.actions,
    };
  },
  async 'fan-live'({ matchToWatch }) {
    const match = await matchToWatch(API_URL);
    let accepted = 0;
    return {
      env: { LEAGUE: match.league },
      must: ['log-goal', 'goal-seen'],
      actions: {
        async 'log-goal'() {
          await match.goal();
          accepted = Date.now();
        },
        // The flow itself waits 5 seconds at most. This is only to know, and Maestro's own time
        // is in it.
        'goal-seen': async () => `${Date.now() - accepted} ms after the API took the goal`,
      },
    };
  },
};

/** The invitations of `two-teams` go by e-mail. */
async function checkMail() {
  const answer = await fetch(`${MAILPIT}/readyz`).catch(() => null);
  if (!answer?.ok)
    throw new Error(`Mailpit does not answer on ${MAILPIT}: see docs/local-setup.md`);
}

/** Asks for an action as a flow does. */
async function ask(url, action) {
  const answer = await fetch(`${url}/${action}`, { method: 'POST' });
  if (!answer.ok) throw new Error(`${action}: ${await answer.text()}`);
}

async function main() {
  const { values: options, positionals } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    allowPositionals: true,
    options: {
      device: { type: 'string', default: process.env.E2E_DEVICE },
      'build-only': { type: 'boolean' },
      'skip-build': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const [name, ...chosen] = positionals;
  const isDry = name === 'dry-run';
  const platform = isDry ? null : platforms[name];
  const flows = isDry ? ['two-teams'] : chosen.length > 0 ? chosen : Object.keys(FLOWS);
  const isKnown = platform || (isDry && chosen.length === 0);
  if (options.help || !isKnown || flows.some((flow) => !FLOWS[flow])) {
    console.log(`${HELP}\nflows: ${Object.keys(FLOWS).join(', ')}`);
    process.exitCode = options.help ? 0 : 1;
    return;
  }
  const sh = { run, read, undo, tidy };
  const place = { app: APP, out: OUT, apiUrl: API_URL, port: API_PORT };
  Object.assign(process.env, {
    MAESTRO_CLI_NO_ANALYTICS: '1',
    MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
    MAESTRO_DISABLE_UPDATE_CHECK: 'true',
    MAESTRO_DRIVER_STARTUP_TIMEOUT: process.env.MAESTRO_DRIVER_STARTUP_TIMEOUT ?? '300000',
  });

  platforms.android.removeLeftovers(APP);

  // All that can be missing, before the parts that take long.
  let device;
  if (!options['build-only']) {
    try {
      process.loadEnvFile(join(ROOT, '.env'));
    } catch {
      throw new Error('there is no .env: see docs/local-setup.md');
    }
    await checkPorts();
    if (flows.includes('two-teams')) await checkMail();
    if (platform) {
      await read('maestro', ['--version']).catch(() => {
        throw new Error('Maestro is missing: brew install mobile-dev-inc/tap/maestro');
      });
      device = await platform.device(sh, options.device);
    }
  }

  await run('pnpm', [
    ...['-w', 'exec', 'turbo', 'run', 'build'],
    ...['--filter=@ss/api', '--filter=@ss/worker', '--filter=@ss/mobile^...'],
  ]);
  if (platform && !options['skip-build']) await platform.build(sh, place);
  if (options['build-only']) return;

  rmSync(LOGS, { recursive: true, force: true });
  mkdirSync(LOGS, { recursive: true });
  await run('pnpm', ['--filter', '@ss/db', 'db:deploy']);
  await run('pnpm', ['--filter', '@ss/db', 'db:seed']);
  const [api, worker] = [server('api', API_PORT), server('worker', WORKER_PORT)];
  // Again: the build took long.
  await checkPorts();
  await Promise.all([api.start(), worker.start()]);

  // Not before the build: it needs the libraries' dist folders.
  const seed = await import('./seed.mjs');
  const env = {};
  const actions = new Map();
  const missing = new Set();
  const games = new Map();
  for (const flow of flows) {
    const made = await FLOWS[flow](seed, api);
    Object.assign(env, made.env);
    games.set(flow, made);
    for (const action of made.must) missing.add(`${flow}/${action}`);
    for (const [action, task] of Object.entries(made.actions)) {
      actions.set(`${flow}/${action}`, async () => {
        let said;
        try {
          said = (await task()) ?? 'done';
        } catch (err) {
          if (!made.describe) throw err;
          throw new Error(`${err.message}\n${await standing(made.describe)}`, { cause: err });
        }
        missing.delete(`${flow}/${action}`);
        mark(`${flow}/${action}: ${said}`);
        return said;
      });
    }
  }
  env.CONTROL_URL = await listen(actions);
  const checkAsked = () => {
    if (missing.size > 0) throw new Error(`nobody asked for ${[...missing].join(', ')}`);
  };

  if (isDry) {
    const { playHome } = await import('./dry-run.mjs');
    const tell = (action) => ask(env.CONTROL_URL, `two-teams/${action}`);
    await playHome(games.get('two-teams').match, tell, (step) => mark(`home phone: ${step}`));
    checkAsked();
    console.log('The dry run passed');
    return;
  }

  await platform.install(sh, device, place);
  // One at a time: of several at once Maestro says only at the end of each how it went, and not
  // its steps. A flow that fails does not keep the others from being played.
  const failed = [];
  for (const flow of flows) {
    // A flow that failed may have left it stopped.
    await api.start();
    mark(`Playing ${flow} on ${device.name}`);
    try {
      await play('maestro', [
        ...['--udid', device.id, 'test', '--no-ansi', '--flatten-debug-output'],
        ...['--debug-output', join(LOGS, 'maestro', flow)],
        ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
        join(import.meta.dirname, 'flows', `${flow}.yaml`),
      ]);
      mark(`${flow} passed`);
    } catch (err) {
      if (interrupted) throw err;
      failed.push(flow);
      mark(`${flow} failed: ${err.message}`);
      const { describe } = games.get(flow);
      if (describe) mark(await standing(describe));
    }
  }
  if (failed.length > 0) throw new Error(`failed: ${failed.join(', ')}. The steps are in ${PLAY}`);
  checkAsked();
  console.log('All flows passed');
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    console.error(`${signal}: stopping what this run started`);
    void Promise.all([...running].map(stop))
      .then(putBack)
      .then(() => process.exit(130));
  });
}

try {
  await main();
} catch (err) {
  if (!interrupted) console.error(`\n${err.message}`);
  process.exitCode = 1;
} finally {
  if (!interrupted) await putBack();
}
