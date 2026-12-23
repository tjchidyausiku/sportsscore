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
