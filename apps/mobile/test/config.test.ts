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
  expect(build(undefined, undefined).extra).toEqual({ apiUrl: 'http://localhost:4000' });
  expect(build('preview', '').extra).toEqual({ apiUrl: 'http://localhost:4000' });
  expect(build(undefined, 'http://192.168.0.5:4001').extra).toEqual({
    apiUrl: 'http://192.168.0.5:4001',
  });
});
