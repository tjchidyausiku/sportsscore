// How the app is built, checked and put on a device, for each platform. `sh` is what run-e2e.mjs
// gives: `sh.run` shows a command's output, `sh.read` returns it, `sh.undo` is for later.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

const APP_ID = 'app.sportsscore.mobile';

/** What a build must not take over from the shell or .env: it talks to nobody but the test API. */
const buildEnv = (apiUrl) => ({
  EXPO_PUBLIC_API_URL: apiUrl,
  EXPO_NO_TELEMETRY: '1',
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
  writeFileSync(file, [before?.trimEnd() ?? '', mark, ...lines, ''].join('\n'));
  return sh.undo(() => (before === null ? rmSync(file) : writeFileSync(file, before)));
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
    return { id: found.udid, name: found.name, booted: found.state === 'Booted' };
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
    if (!device.booted) {
      sh.undo(() => sh.read('xcrun', ['simctl', 'shutdown', device.id]));
      await sh.run('xcrun', ['simctl', 'boot', device.id]);
    }
    await sh.run('xcrun', ['simctl', 'bootstatus', device.id]);
    await sh.run('xcrun', ['simctl', 'install', device.id, app]);
  },
};

/** Large, and the same for every run, so another place can be named. */
const iosData = (out) => process.env.E2E_DERIVED_DATA ?? join(out, 'ios');

const sdk = () => process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = () => (sdk() ? join(sdk(), 'platform-tools/adb') : 'adb');
const APK = 'app/build/outputs/apk/release/app-release.apk';

export const android = {
  async device(sh, wanted) {
    const list = await sh.read(adb(), ['devices']).catch(() => {
      throw new Error('no adb: install the Android SDK, and set ANDROID_HOME');
    });
    const ids = [...list.matchAll(/^(\S+)\tdevice$/gm)].map(([, id]) => id);
    const id = wanted ?? ids.find((each) => each.startsWith('emulator-'));
    if (!id || !ids.includes(id)) {
      throw new Error(`no Android emulator ${wanted ?? ''} is running: start one first`);
    }
    return { id, name: id, booted: true };
  },

  async build(sh, { app, apiUrl }) {
    if (!sdk()) throw new Error('set ANDROID_HOME to the Android SDK');
    const env = { ...buildEnv(apiUrl), ALLOW_LOCALHOST_HTTP: '1' };
    // Anew each time: what allows http:// must neither be missing nor stay behind unseen.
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
  },

  async install(sh, device, { app, apiUrl, port }) {
    const apk = join(app, 'android', APK);
    if (!existsSync(apk)) throw new Error(`there is no ${apk}: run it without --skip-build`);
    checkConfig(await sh.read('unzip', ['-p', apk, 'assets/app.config']), apiUrl);
    const on = (...args) => [adb(), ['-s', device.id, ...args]];
    // One that was signed with another key is in the way.
    await sh.read(...on('uninstall', APP_ID)).catch(() => {});
    await sh.run(...on('install', '-r', apk));
    // The emulator's own localhost:4300 is then the API here.
    await sh.run(...on('reverse', `tcp:${port}`, `tcp:${port}`));
    sh.undo(() => sh.read(...on('reverse', '--remove', `tcp:${port}`)));
  },
};
