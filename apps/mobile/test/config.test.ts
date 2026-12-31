import type { ExpoConfig } from 'expo/config';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHANNEL } from '@/push/channel';
import config from '../app.config';

const { APP_ENV, EXPO_PUBLIC_API_URL } = process.env;

function build(appEnv: string | undefined, url: string | undefined) {
  delete process.env.APP_ENV;
  delete process.env.EXPO_PUBLIC_API_URL;
  if (appEnv !== undefined) process.env.APP_ENV = appEnv;
  if (url !== undefined) process.env.EXPO_PUBLIC_API_URL = url;
  return config();
}

afterAll(() => {
  build(APP_ENV, undefined);
  if (EXPO_PUBLIC_API_URL !== undefined) process.env.EXPO_PUBLIC_API_URL = EXPO_PUBLIC_API_URL;
});

it('has the names that the stores will know it by', () => {
  const app = build(undefined, undefined);
  expect(app).toMatchObject({
    name: 'SportsScore',
    scheme: 'sportsscore',
    ios: { bundleIdentifier: 'app.sportsscore.mobile' },
    android: { package: 'app.sportsscore.mobile' },
  });
});

describe('push credentials', () => {
  const PROJECT = '00000000-0000-4000-8000-000000000001';
  type Plugin = [string, Record<string, unknown>];
  function push(project?: string, services?: string) {
    if (project !== undefined) process.env.EXPO_PROJECT_ID = project;
    if (services !== undefined) process.env.GOOGLE_SERVICES_FILE = services;
    const app = build(undefined, undefined);
    const plugins = app.plugins as (string | Plugin)[];
    const [, options] = plugins.find((p) => p[0] === 'expo-notifications') as Plugin;
    return { app, options };
  }
  const { EXPO_PROJECT_ID, GOOGLE_SERVICES_FILE } = process.env;
  const clear = () => {
    delete process.env.EXPO_PROJECT_ID;
    delete process.env.GOOGLE_SERVICES_FILE;
  };
  beforeEach(clear);
  afterAll(() => {
    clear();
    if (EXPO_PROJECT_ID !== undefined) process.env.EXPO_PROJECT_ID = EXPO_PROJECT_ID;
    if (GOOGLE_SERVICES_FILE !== undefined) process.env.GOOGLE_SERVICES_FILE = GOOGLE_SERVICES_FILE;
  });

  it('are not needed for a build', () => {
    const { app, options } = push('', ' ');
    expect(app.extra).not.toHaveProperty('eas');
    expect(app.android).not.toHaveProperty('googleServicesFile');
    // Without a paid Apple account a phone build with this entitlement cannot be signed.
    expect(options.enableRemoteNotifications).toBe(false);
  });

  it('are taken from the environment', () => {
    const { app, options } = push(PROJECT, './google-services.json');
    expect(app.extra).toMatchObject({ eas: { projectId: PROJECT } });
    expect(app.android).toMatchObject({ googleServicesFile: './google-services.json' });
    expect(options.enableRemoteNotifications).toBe(true);
  });

  it('are refused when the project is not an id', () => {
    expect(() => push('@owner/app')).toThrow('EXPO_PROJECT_ID');
  });

  it('come with the channel that the app names', () => {
    expect(push().options.defaultChannel).toBe(CHANNEL);
  });
});

it('refuses a production build without an https address of the API', () => {
  expect(() => build('production', undefined)).toThrow('EXPO_PUBLIC_API_URL');
  expect(() => build('production', '  ')).toThrow('EXPO_PUBLIC_API_URL');
  expect(() => build('production', 'http://api.example.com')).toThrow('https://');
  expect(build('production', 'https://api.example.com').extra).toEqual({
    apiUrl: 'https://api.example.com',
  });
});

it('talks to this computer in any other build, unless told otherwise', () => {
  const webUrl = 'http://localhost:3000';
  expect(build(undefined, undefined).extra).toEqual({ apiUrl: 'http://localhost:4000', webUrl });
  expect(build('preview', '').extra).toEqual({ apiUrl: 'http://localhost:4000', webUrl });
  expect(build(undefined, 'http://192.168.0.5:4001').extra).toEqual({
    apiUrl: 'http://192.168.0.5:4001',
    webUrl,
  });
});

describe('the address of the website', () => {
  const { EXPO_PUBLIC_WEB_URL } = process.env;
  afterEach(() => {
    delete process.env.EXPO_PUBLIC_WEB_URL;
    if (EXPO_PUBLIC_WEB_URL !== undefined) process.env.EXPO_PUBLIC_WEB_URL = EXPO_PUBLIC_WEB_URL;
  });
  const webIn = (appEnv: string | undefined, url: string) => {
    process.env.EXPO_PUBLIC_WEB_URL = url;
    return build(appEnv, 'https://api.example.com').extra?.webUrl as unknown;
  };

  it('is as given, without a slash at the end', () => {
    expect(webIn(undefined, 'http://web.example.com:3000/')).toBe('http://web.example.com:3000');
    expect(webIn('production', 'https://example.com')).toBe('https://example.com');
  });

  it('must be https in a production build, which can do without', () => {
    expect(() => webIn('production', 'http://example.com')).toThrow('EXPO_PUBLIC_WEB_URL');
    expect(webIn('production', ' ')).toBeUndefined();
  });
});

describe('http:// on Android', () => {
  const PLUGIN = './plugins/with-localhost-http';
  const { ALLOW_LOCALHOST_HTTP } = process.env;
  afterEach(() => {
    delete process.env.ALLOW_LOCALHOST_HTTP;
    if (ALLOW_LOCALHOST_HTTP !== undefined) process.env.ALLOW_LOCALHOST_HTTP = ALLOW_LOCALHOST_HTTP;
  });
  function pluginsWith(value: string | undefined, appEnv?: string) {
    delete process.env.ALLOW_LOCALHOST_HTTP;
    if (value !== undefined) process.env.ALLOW_LOCALHOST_HTTP = value;
    return build(appEnv, 'https://api.example.com').plugins;
  }

  it('stays blocked unless a test build asks for it', () => {
    expect(pluginsWith(undefined)).not.toContain(PLUGIN);
    expect(pluginsWith('')).not.toContain(PLUGIN);
    expect(pluginsWith('0')).not.toContain(PLUGIN);
    expect(pluginsWith(undefined, 'production')).not.toContain(PLUGIN);
    expect(pluginsWith('1')).toContain(PLUGIN);
  });

  it('cannot be allowed in a production build', () => {
    expect(() => pluginsWith('1', 'production')).toThrow('ALLOW_LOCALHOST_HTTP');
  });

  it('is allowed to this computer only', async () => {
    type Mod = (given: object) => Promise<{ modResults: unknown }>;
    const plugin = jest.requireActual<
      (app: ExpoConfig) => { mods: { android: Record<string, Mod> } }
    >('../plugins/with-localhost-http');
    const app = plugin({ name: 'Test', slug: 'test' });
    const platformProjectRoot = mkdtempSync(join(tmpdir(), 'ss-android-'));
    const run = (mod: string, modResults: object) =>
      app.mods.android[mod]?.({ ...app, modResults, modRequest: { platformProjectRoot } });
    try {
      const application = { $: { 'android:name': '.MainApplication' } };
      await run('manifest', { manifest: { application: [application] } });
      expect(application.$).toEqual({
        'android:name': '.MainApplication',
        'android:networkSecurityConfig': '@xml/localhost_http',
      });
      await run('dangerous', {});
      const rules = readFileSync(
        join(platformProjectRoot, 'app/src/main/res/xml/localhost_http.xml'),
        'utf8',
      );
      expect(rules.match(/<domain [^>]*>[^<]*/g)).toEqual([
        '<domain includeSubdomains="false">localhost',
      ]);
      expect(rules).toContain('<base-config cleartextTrafficPermitted="false" />');
    } finally {
      rmSync(platformProjectRoot, { recursive: true });
    }
  });
});
