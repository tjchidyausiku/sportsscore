import supported from 'expo/bundledNativeModules.json';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Whether a version is in a range of the kinds that Expo's list uses: `1.2.3`, `~1.2.3`, `^1.2.3`. */
function fits(version: string, range: string): boolean {
  const [, kind, ...low] = /^([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(range) ?? [];
  if (low.length !== 3) return version === range;
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  const [a = 0, b = 0, c = 0] = low.map(Number);
  if (kind === '') return version === range;
  if (major !== a || (kind === '~' && minor !== b)) return false;
  return minor > b || (minor === b && patch >= c);
}

/**
 * pnpm installs missing peers by itself, in their newest version. For a native library that may
 * be one that this Expo SDK cannot be built with, which only the build on a Mac would show.
 */
it('has every native library in the version that Expo supports, those of other packages too', () => {
  const lock = readFileSync(join(__dirname, '../../../pnpm-lock.yaml'), 'utf8');
  const packages = lock.slice(lock.indexOf('\npackages:'), lock.indexOf('\nsnapshots:'));
  const locked = [...packages.matchAll(/^ {2}'?(@?[^@'\s]+)@([^:'(\s]+)'?:$/gm)]
    .map(([, name = '', version = '']) => ({ name, version }))
    // The rest of the list, as React itself, the website may use in another version.
    .filter(({ name }) => /^(@expo\/|expo|@react-native|react-native)/.test(name));
  const ranges = supported as Record<string, string>;
  const known = locked.filter(({ name }) => ranges[name] !== undefined);
  expect(known.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['react-native', 'react-native-worklets', 'expo-router']),
  );
  const wrong = known
    .filter(({ name, version }) => !fits(version, ranges[name] as string))
    .map(({ name, version }) => `${name} is ${version}, Expo supports ${ranges[name]}`);
  expect(wrong).toEqual([]);
});
