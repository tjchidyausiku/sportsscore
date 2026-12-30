// How the app is built, checked and put on a device, for each platform. `sh` is what run-e2e.mjs
// gives: `sh.run` shows a command's output, `sh.read` returns it, and `sh.undo` takes what puts
// things back, before they are changed. Only `sh.tidy` still runs commands then.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

const APP_ID = 'app.sportsscore.mobile';

/** What a build must not take over from the shell or .env: it talks to nobody but the test API. */
const buildEnv = (apiUrl) => ({
  EXPO_PUBLIC_API_URL: apiUrl,
  EXPO_NO_TELEMETRY: '1',
  // Uncommitted changes are no reason to ask: prebuild writes only what git ignores.
  EXPO_NO_GIT_STATUS: '1',
  EXPO_PROJECT_ID: undefined,
  GOOGLE_SERVICES_FILE: undefined,
  APP_ENV: undefined,
});

/** The address is fixed in the build, so a wrong one would only show as a flow that fails. */
function checkConfig(text, apiUrl) {
  const { extra } = JSON.parse(text);
  if (extra?.apiUrl !== apiUrl) {
    throw new Error(`the built app talks to ${extra?.apiUrl}, not to ${apiUrl}: build it again`);
  }
  if (extra.eas) throw new Error('the built app has an Expo project: build it again without');
}

/**
 * Xcode's build steps read their environment from this file, whatever xcodebuild was given. Only
 * for the build: otherwise the next `pnpm ios` would make an app for the test API too.
 */
function xcodeEnv(sh, folder, env) {
  const file = join(folder, '.xcode.env.local');
  const mark = '# Added by e2e/run-e2e.mjs for one build.';
  // What is behind the mark was left there by a run that was killed.
  const before = existsSync(file) ? readFileSync(file, 'utf8').split(mark)[0] : null;
  const lines = Object.entries({ ...env, NODE_BINARY: process.execPath }).map(([key, value]) =>
    value === undefined ? `unset ${key}` : `export ${key}='${value}'`,
  );
  const restore = sh.undo(() =>
    before === null ? rmSync(file, { force: true }) : writeFileSync(file, before),
  );
  writeFileSync(file, [before?.trimEnd() ?? '', mark, ...lines, ''].join('\n'));
  return restore;
}

/**
 * Starts the simulator unless it runs already, and shuts down only one that was started here.
 * Whether it runs is asked now: since it was chosen, the build has taken minutes.
 */
async function boot(sh, id) {
  const list = JSON.parse(await sh.read('xcrun', ['simctl', 'list', 'devices', '-j']));
  const { state } = Object.values(list.devices)
    .flat()
    .find(({ udid }) => udid === id);
  if (state === 'Booted' || state === 'Booting') return;
  const booting = sh.read('xcrun', ['simctl', 'boot', id]);
  // Somebody else can still be faster: simctl then refuses, and says which state it is in. When
  // it was interrupted, the simulator may be starting, and it is ours.
  const refused = booting.then(
    () => null,
    (err) => /current state: (\w+)/.exec(err.message)?.[1] ?? null,
  );
  sh.undo(async () => {
    if ((await refused) === null) await sh.tidy('xcrun', ['simctl', 'shutdown', id]);
  });
  if (!/^Boot(ed|ing)$/.test(await refused)) await booting;
}

export const ios = {
  async device(sh, wanted) {
    if (process.platform !== 'darwin') throw new Error('the iOS Simulator needs a Mac');
    const list = JSON.parse(
      await sh.read('xcrun', ['simctl', 'list', 'devices', 'available', '-j']).catch(() => {
        throw new Error('no iOS Simulator: install Xcode, and an iOS platform in its settings');
      }),
    );
    const all = Object.entries(list.devices).flatMap(([runtime, devices]) =>
      runtime.includes('iOS') ? devices : [],
    );
    const iphones = all.filter(({ name }) => name.startsWith('iPhone'));
    const found = wanted
      ? all.find(({ udid, name }) => udid === wanted || name === wanted)
      : (iphones.find(({ state }) => state === 'Booted') ?? iphones.at(-1));
    if (!found) throw new Error(`no iOS simulator ${wanted ?? 'of an iPhone'} on this Mac`);
    return { id: found.udid, name: found.name };
  },

  async build(sh, { app, out, apiUrl }) {
    const folder = join(app, 'ios');
    const env = buildEnv(apiUrl);
    if (!existsSync(folder)) {
      await sh.run('pnpm', ['exec', 'expo', 'prebuild', '--platform', 'ios'], { cwd: app, env });
    }
    const restore = xcodeEnv(sh, folder, env);
    // Quiet, and only for this Mac's processor. Half of its cores leave the memory for the linker.
    await sh.run(
      'xcodebuild',
      [
        ...['-workspace', 'SportsScore.xcworkspace', '-scheme', 'SportsScore'],
        ...['-configuration', 'Release', '-destination', 'generic/platform=iOS Simulator'],
        ...['-derivedDataPath', iosData(out), '-skipMacroValidation', '-quiet'],
        ...['-jobs', String(Math.max(1, Math.floor(availableParallelism() / 2) - 1))],
        `ARCHS=${process.arch === 'arm64' ? 'arm64' : 'x86_64'}`,
        ...['ONLY_ACTIVE_ARCH=YES', 'COMPILER_INDEX_STORE_ENABLE=NO', 'build'],
      ],
      { cwd: folder, env: { ...env, LANG: 'en_US.UTF-8' } },
    );
    await restore();
  },

  async install(sh, device, { out, apiUrl }) {
    const app = join(iosData(out), 'Build/Products/Release-iphonesimulator/SportsScore.app');
    if (!existsSync(app)) throw new Error(`there is no app in ${app}: run it without --skip-build`);
    checkConfig(readFileSync(join(app, 'EXConstants.bundle/app.config'), 'utf8'), apiUrl);
    await boot(sh, device.id);
    await sh.run('xcrun', ['simctl', 'bootstatus', device.id]);
    await sh.run('xcrun', ['simctl', 'install', device.id, app]);
  },
};

/** Large, and the same for every run, so another place can be named. */
const iosData = (out) => process.env.E2E_DERIVED_DATA ?? join(out, 'ios');

const sdk = () => process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = () => (sdk() ? join(sdk(), 'platform-tools/adb') : 'adb');
/** Kept outside the project, which does not outlive the build. */
const apkIn = (out) => join(out, 'app-release.apk');

/**
 * Deletes the generated project, `apps/mobile/android`. With the exception for http:// in it,
 * `expo run:android` would build every later app from it, also one for production.
 */
const removeProject = (app) =>
  rmSync(join(app, 'android'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

export const android = {
  /** What a run left behind that was killed. */
  removeLeftovers(app) {
    const mark = join(app, 'android/app/src/main/res/xml/localhost_http.xml');
    if (existsSync(mark)) removeProject(app);
  },

  async device(sh, wanted) {
    const list = await sh.read(adb(), ['devices']).catch(() => {
      throw new Error('no adb: install the Android SDK, and set ANDROID_HOME');
    });
    const ids = [...list.matchAll(/^(\S+)\tdevice$/gm)].map(([, id]) => id);
    const id = wanted ?? ids.find((each) => each.startsWith('emulator-'));
    if (!id || !ids.includes(id)) {
      throw new Error(`no Android emulator ${wanted ?? ''} is running: start one first`);
    }
    return { id, name: id };
  },

  async build(sh, { app, out, apiUrl }) {
    if (!sdk()) throw new Error('set ANDROID_HOME to the Android SDK');
    if (await sh.read('git', ['ls-files', join(app, 'android')])) {
      throw new Error('apps/mobile/android is in git, so it is not a generated project');
    }
    const env = { ...buildEnv(apiUrl), ALLOW_LOCALHOST_HTTP: '1' };
    mkdirSync(out, { recursive: true });
    // Else --skip-build would take an older app after a build that failed.
    rmSync(apkIn(out), { force: true });
    const remove = sh.undo(() => removeProject(app));
    await sh.run(
      'pnpm',
      ['exec', 'expo', 'prebuild', '--platform', 'android', '--clean', '--no-install'],
      { cwd: app, env },
    );
    await sh.run(
      './gradlew',
      [
        ...[':app:assembleRelease', '--no-daemon', '--console=plain'],
        // An emulator on a PC, and nearly every phone.
        '-PreactNativeArchitectures=x86_64,arm64-v8a',
        '-Dorg.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=1g',
      ],
      { cwd: join(app, 'android'), env: { ...env, NODE_ENV: 'production' } },
    );
    copyFileSync(join(app, 'android/app/build/outputs/apk/release/app-release.apk'), apkIn(out));
    await remove();
  },

  async install(sh, device, { out, apiUrl, port }) {
    const apk = apkIn(out);
    if (!existsSync(apk)) throw new Error(`there is no ${apk}: run it without --skip-build`);
    checkConfig(await sh.read('unzip', ['-p', apk, 'assets/app.config']), apiUrl);
    const on = (...args) => [adb(), ['-s', device.id, ...args]];
    // One that was signed with another key is in the way.
    await sh.read(...on('uninstall', APP_ID)).catch(() => {});
    await sh.run(...on('install', '-r', apk));
    // The emulator's own localhost:4300 is then the API here.
    sh.undo(() => sh.tidy(...on('reverse', '--remove', `tcp:${port}`)));
    await sh.run(...on('reverse', `tcp:${port}`, `tcp:${port}`));
  },
};
