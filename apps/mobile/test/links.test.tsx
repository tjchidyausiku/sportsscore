import { router } from 'expo-router';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import { disk } from './fakes';
import { match, serveSites, site } from './fan-server';
import { later, NOW, open, pathname } from './fan-play';
import { redirectSystemPath } from '../app/+native-intent';

/** The phone's side of links, in place of the testing library's own, which never brings one. */
const phoneLinks = {
  listeners: new Set<(event: { url: string }) => void>(),
  /** The last link that the phone gave to the app since it started. */
  last: null as string | null,
  /** The phone gives the app a link. */
  give(url: string): void {
    phoneLinks.last = url;
    for (const tell of [...phoneLinks.listeners]) tell({ url });
  },
};
Object.assign(jest.requireMock('expo-linking'), {
  addEventListener(_: 'url', listener: (event: { url: string }) => void) {
    phoneLinks.listeners.add(listener);
    return { remove: () => phoneLinks.listeners.delete(listener) };
  },
  getLinkingURL: () => phoneLinks.last,
});

const FIRST = match('m1', 'Dynamos', 'CAPS', '2026-12-27T13:00:00.000Z');
const SECOND = match('m2', 'Ngezi', 'Herentals', '2026-12-27T13:00:00.000Z');
const back = () => act(async () => router.back());

/** The app starts, but its database is slow. */
async function startSlowly(url = '/'): Promise<void> {
  disk.readMs = 2000;
  await renderRouter('./app', { initialUrl: url });
  await later(1000);
  expect(screen.queryAllByRole('header')).toEqual([]);
}
const finishStart = () => later(60_000);

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  phoneLinks.last = null;
  phoneLinks.listeners.clear();
  serveSites({ site: site('harare', 'Harare League'), fixtures: [FIRST, SECOND] });
});

it('opens the page of a link that arrives while the app is still starting', async () => {
  await startSlowly();
  await act(async () => phoneLinks.give('sportsscore://match/harare/m1'));
  await finishStart();
  expect(pathname()).toBe('/match/harare/m1');
  await back();
  expect(pathname()).toBe('/');
});

it('opens the page of a link that came before anything listened for one', async () => {
  await startSlowly();
  // The router had asked for the link of the start, and did not listen yet.
  phoneLinks.last = 'sportsscore://match/harare/m1';
  await finishStart();
  expect(pathname()).toBe('/match/harare/m1');
  await back();
  expect(pathname()).toBe('/');
});

it('opens the last of two links, and each once', async () => {
  await startSlowly();
  await act(async () => phoneLinks.give('sportsscore://match/harare/m1'));
  await act(async () => phoneLinks.give('sportsscore:///match/harare/m2?from=x'));
  await finishStart();
  expect(pathname()).toBe('/match/harare/m2');
  await back();
  expect(pathname()).toBe('/match/harare/m1');
  await back();
  expect(pathname()).toBe('/');
});

it('opens the link that started the app, however slow that is, and only once', async () => {
  phoneLinks.last = 'sportsscore://match/harare/m1';
  await startSlowly('/match/harare/m1');
  await finishStart();
  expect(pathname()).toBe('/match/harare/m1');
  await back();
  expect(pathname()).toBe('/');
  expect(router.canGoBack()).toBe(false);
});

it('opens a link that arrives while the app is open', async () => {
  await open('/settings');
  await act(async () => phoneLinks.give('sportsscore://match/harare/m2'));
  await later(0);
  expect(pathname()).toBe('/match/harare/m2');
  await back();
  expect(pathname()).toBe('/settings');
});

describe('the link behind a match code', () => {
  const code = () => screen.getByLabelText('Match code').props.value as string;

  it('opens the page with the code, also when it starts the app', async () => {
    phoneLinks.last = 'sportsscore://join/ABCD2345';
    await startSlowly(redirectSystemPath({ path: phoneLinks.last, initial: true }) as string);
    await finishStart();
    expect(pathname()).toBe('/join/ABCD2345');
    expect(code()).toBe('ABCD-2345');
    await back();
    expect(pathname()).toBe('/');
  });

  it('opens it once in an app that is still starting, or open', async () => {
    await startSlowly();
    await act(async () => phoneLinks.give('sportsscore://join/abcd-2345?from=x#y'));
    await finishStart();
    expect(pathname()).toBe('/join/ABCD2345');
    await act(async () => phoneLinks.give('sportsscore:///join/EFGH6789'));
    await later(0);
    expect(code()).toBe('EFGH-6789');
    await back();
    expect(code()).toBe('ABCD-2345');
    await back();
    expect(pathname()).toBe('/');
  });

  it.each([
    'sportsscore://join/ABCD234O',
    'sportsscore://join/ABCD2345/more',
    'sportsscore://join/..%2F..%2Fsettings',
    'sportsscore://join/%E0%A4%A',
    'sportsscore://join/<b>ABCD</b>',
    'sportsscore://join',
    'sportsscore://join/?code=ABCD2345',
  ])('lets nothing but a code through: %s', async (url) => {
    await startSlowly();
    phoneLinks.last = url;
    await finishStart();
    expect(pathname()).toBe('/join');
    expect(code()).toBe('');
    expect(await redirectSystemPath({ path: url, initial: true })).toBe('/join');
  });
});

it('cannot be led out of the app by a link', async () => {
  await startSlowly();
  phoneLinks.last = 'sportsscore:////example.com/match/harare/m1';
  await finishStart();
  expect(pathname()).toBe('/example.com/match/harare/m1');
  expect(screen.getByText('This link does not work')).toBeOnTheScreen();
});
