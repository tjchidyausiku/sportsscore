import Constants from 'expo-constants';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { Platform } from 'react-native';
import { boot } from '@/boot';
import { linkFor } from '@/push/open';
import { CHANNEL } from '@/push/channel';
import { QUIET_MS } from '@/ui';
import { appState, disk, network, pushes, resetFakes, secure } from './fakes';
import {
  following,
  later,
  league,
  leaveAndReturn,
  NOW,
  open,
  pathname,
  press,
  teamOf,
} from './fan-play';
import { match, PREMIER, serveDevices, serveSites, site } from './fan-server';
import { fixture, ME, ORG, pack, serve } from './server';

const PROJECT = '00000000-0000-4000-8000-000000000001';
const TOKEN = 'ExponentPushToken[apns-1]';
const UPDATE = 'PATCH /devices/me';
const NEXT = match('m1', 'Dynamos', 'CAPS', '2026-12-27T13:00:00.000Z');
const TEAM = '/team/harare/t-dynamos';
const ASK = 'Hear about your matches?';
const goalIn = (fixtureId: string) => ({ slug: 'harare', fixtureId, kind: 'score' });
const SILENT = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};
const QUIET = { ...SILENT, shouldShowBanner: true, shouldShowList: true };

const extra = Constants.expoConfig!.extra as { eas?: { projectId: string } };
let phones: ReturnType<typeof serveDevices>;

/** For a question that has just appeared. */
async function answer(name: string): Promise<void> {
  await later(QUIET_MS + 50);
  await press(name);
  await later(0);
}
const notifications = () => screen.getByRole('switch', { name: /^Match notifications/ });
async function flip(): Promise<void> {
  await fireEvent.press(notifications());
  await later(0);
  await later(0);
}
const patches = () => network.sent(UPDATE).map((r) => r.body);
const back = () => act(async () => router.back());
/** A phone that follows a team and is notified. */
async function notified(): Promise<void> {
  await following(teamOf('harare', 't-dynamos'));
  phones = serveDevices();
  phones.known.set('phone1.secret1', []);
  const { fan } = await boot();
  fan.start('en');
  await expect(fan.push.enablePush()).resolves.toBe('on');
  phones.tokens.set('phone1', TOKEN);
  // This run of the app is over.
  pushes.tokenListeners.clear();
  network.requests.length = 0;
  pushes.tokenRequests.length = 0;
}
const offline = (down: boolean) => {
  network.down = down;
  network.state = { isConnected: !down, isInternetReachable: !down };
};

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  extra.eas = { projectId: PROJECT };
  phones = serveDevices();
  serveSites({ site: site('harare', 'Harare League'), fixtures: [NEXT] });
});
afterEach(() => {
  delete extra.eas;
});

describe('the question', () => {
  it('permission is asked on the first follow, after a sentence saying why, never at start', async () => {
    await open(TEAM);
    expect(pushes.questions).toBe(0);
    await press('Follow Dynamos');
    expect(screen.getByText(ASK)).toBeOnTheScreen();
    expect(screen.getByText(/lineups, kick-off, scores and full time/)).toBeOnTheScreen();
    expect(pushes.questions).toBe(0);
    await answer('Turn on notifications');
    expect(pushes.questions).toBe(1);
    expect(screen.queryByText(ASK)).toBeNull();
    expect(pushes.tokenRequests).toEqual([PROJECT]);
    expect(patches()).toEqual([{ pushToken: TOKEN }]);
    await screen.unmount();
    await open('/settings');
    expect(notifications()).toBeChecked();
    expect(pushes.questions).toBe(1);
  });

  it('saying no keeps the follow', async () => {
    pushes.says = 'denied';
    await open(TEAM);
    await press('Follow Dynamos');
    await answer('Turn on notifications');
    expect(screen.getByRole('button', { name: 'Following Dynamos. Tap to stop' })).toBeVisible();
    expect(phones.known.get('phone1.secret1')).toEqual([teamOf('harare', 't-dynamos')]);
    expect(pushes.tokenRequests).toEqual([]);
    expect(network.sent(UPDATE)).toEqual([]);
    await screen.unmount();

    await open('/settings');
    expect(notifications()).not.toBeChecked();
    expect(screen.getByText(/phone's settings don't allow notifications/)).toBeOnTheScreen();
    await press("Open the phone's settings");
    expect(pushes.settingsOpened).toBe(1);
    // Allowed there.
    pushes.permission = { status: 'granted', canAskAgain: false };
    await leaveAndReturn(5000);
    expect(notifications()).toBeChecked();
    expect(screen.queryByText(/phone's settings don't allow/)).toBeNull();
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('"not now" keeps the question of the phone for later, and is not asked again', async () => {
    await open(TEAM);
    await press('Follow Dynamos');
    await answer('Not now');
    expect(screen.queryByText(ASK)).toBeNull();
    expect(pushes.questions).toBe(0);
    expect(phones.known.get('phone1.secret1')).toHaveLength(1);
    await later(1000);
    await press(/^Following Dynamos/);
    await later(1000);
    await press('Follow Dynamos');
    expect(screen.queryByText(ASK)).toBeNull();
    await screen.unmount();
    await open('/settings');
    expect(notifications()).not.toBeChecked();
    await flip();
    expect(pushes.questions).toBe(1);
    expect(notifications()).toBeChecked();
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('is asked in the panel in which several competitions are chosen', async () => {
    const cup = { ...PREMIER, id: 'c2', name: 'Cup' };
    serveSites({
      site: site('harare', 'Harare League'),
      competitions: [PREMIER, cup],
      fixtures: [NEXT],
    });
    await open('/org/harare');
    await press('Follow Harare League');
    await later(QUIET_MS + 50);
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Cup' }));
    await later(0);
    expect(screen.getByText(ASK)).toBeOnTheScreen();
    await answer('Not now');
    // Back to the choice, to go on with it.
    expect(screen.getByRole('checkbox', { name: 'Cup' })).toBeChecked();
    await later(QUIET_MS + 50);
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Premier' }));
    await later(0);
    expect(screen.queryByText(ASK)).toBeNull();
    expect((await boot()).fan.follows.state().follows).toHaveLength(2);
  });

  it('does not keep the page waiting for the token', async () => {
    pushes.busy = new Promise(() => {});
    await open(TEAM);
    await press('Follow Dynamos');
    await answer('Turn on notifications');
    expect(pushes.tokenRequests).toHaveLength(1);
    expect(screen.queryByText(ASK)).toBeNull();
  });

  it('stays when the phone cannot save the answer', async () => {
    await open(TEAM);
    await press('Follow Dynamos');
    disk.broken = /INSERT.*push/;
    await answer('Turn on notifications');
    expect(screen.getByText(ASK)).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    expect(pushes.questions).toBe(0);
  });

  it('stays, and says so, when the phone cannot ask its own', async () => {
    await open(TEAM);
    await press('Follow Dynamos');
    pushes.failPermission = true;
    let fail = (): void => {};
    pushes.question = new Promise((r) => (fail = r));
    await answer('Turn on notifications');
    // As in the app, where a change is drawn at once and not only after all of them.
    const react = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    react.IS_REACT_ACT_ENVIRONMENT = false;
    fail();
    for (let step = 0; step < 30; step++) {
      await Promise.resolve();
      jest.advanceTimersByTime(1);
    }
    react.IS_REACT_ACT_ENVIRONMENT = true;
    await later(0);
    expect(screen.getByText(ASK)).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    pushes.failPermission = false;
    await press('Turn on notifications');
    await later(0);
    expect(screen.queryByText(ASK)).toBeNull();
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('is not asked when the follow could not be saved', async () => {
    await open(TEAM);
    disk.broken = /INSERT.*follows/;
    await press('Follow Dynamos');
    expect(screen.queryByText(ASK)).toBeNull();
    expect(screen.getByRole('alert')).toBeOnTheScreen();
  });
});

describe('the token', () => {
  it('a build without push credentials says unavailable and keeps working', async () => {
    delete extra.eas;
    await open(TEAM);
    await press('Follow Dynamos');
    expect(screen.queryByText(ASK)).toBeNull();
    expect(screen.getByRole('button', { name: /^Following Dynamos/ })).toBeOnTheScreen();
    await screen.unmount();
    await open('/settings');
    expect(screen.getByText(/can't receive notifications/)).toBeOnTheScreen();
    expect(screen.queryByRole('switch')).toBeNull();
    await expect((await boot()).fan.push.enablePush()).resolves.toBe('unavailable');
    expect(pushes.questions).toBe(0);
    expect(pushes.tokenRequests).toEqual([]);
  });

  it('is unavailable in a build that lacks the Firebase file, without an error', async () => {
    pushes.noToken = new Error('Default FirebaseApp is not initialized in this process');
    const { fan } = await boot();
    fan.start('en');
    await expect(fan.push.enablePush()).resolves.toBe('unavailable');
    expect(fan.push.state().trouble).toBe('unavailable');
  });

  it('is asked for again after a passing failure, on the next return or start', async () => {
    pushes.noToken = Object.assign(new Error('offline'), {
      code: 'ERR_NOTIFICATIONS_NETWORK_ERROR',
    });
    await open('/settings');
    await flip();
    expect(notifications()).toBeChecked();
    expect(screen.getByText(/not set up yet/)).toBeOnTheScreen();
    pushes.noToken = null;
    await leaveAndReturn(5000);
    expect(screen.queryByText(/not set up yet/)).toBeNull();
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('is sent again by itself while the app is in front, less and less often', async () => {
    await notified();
    const normal = network.routes.get(UPDATE)!;
    network.on(UPDATE, { status: 503 });
    await open('/settings');
    await act(async () => pushes.changeToken('apns-2'));
    await later(0);
    expect(screen.getByText(/not set up yet/)).toBeOnTheScreen();
    const tries = () => network.sent(UPDATE).length;
    expect(tries()).toBe(1);
    await later(80_000);
    expect(tries()).toBe(2);
    // The next pause is longer.
    await later(50_000);
    expect(tries()).toBe(2);
    await later(100_000);
    expect(tries()).toBe(3);
    // Nothing while nobody looks.
    await act(async () => appState.change('background'));
    await later(24 * 60 * 60_000);
    expect(tries()).toBe(3);
    await act(async () => appState.change('active'));
    await later(0);
    expect(tries()).toBe(4);
    network.on(UPDATE, normal);
    await later(60 * 60_000);
    expect(phones.tokens.get('phone1')).toBe('ExponentPushToken[apns-2]');
    expect(screen.queryByText(/not set up yet/)).toBeNull();
    const done = tries();
    await later(24 * 60 * 60_000);
    expect(tries()).toBe(done);
  });

  it('is not asked for again and again in a build that cannot have one', async () => {
    pushes.noToken = new Error('Default FirebaseApp is not initialized in this process');
    const { fan } = await boot();
    fan.start('en');
    await fan.push.enablePush();
    const asked = pushes.tokenRequests.length;
    await later(24 * 60 * 60_000);
    expect(pushes.tokenRequests).toHaveLength(asked);
  });

  it('is watched once when the app could not start at first', async () => {
    await notified();
    disk.broken = /SELECT.*language/;
    await renderRouter('./app', { initialUrl: '/' });
    await later(0);
    await later(0);
    disk.broken = null;
    await press('Try again');
    await later(0);
    expect(pushes.tokenListeners.size).toBe(1);
    await screen.unmount();
    expect(pushes.tokenListeners.size).toBe(0);
  });

  it('does not wait for ever for a phone that never answers', async () => {
    pushes.busy = new Promise(() => {});
    const { fan } = await boot();
    fan.start('en');
    const answered = fan.push.enablePush();
    await later(60_000);
    await expect(answered).resolves.toBe('on');
    expect(fan.push.state().trouble).toBe('waiting');
    pushes.busy = Promise.resolve();
    fan.push.sync();
    await later(0);
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('is sent once, and again only when it is another one', async () => {
    await notified();
    await open('/');
    await leaveAndReturn(60_000);
    expect(network.sent(UPDATE)).toEqual([]);
    await act(async () => pushes.changeToken('apns-2'));
    await later(0);
    expect(patches()).toEqual([{ pushToken: 'ExponentPushToken[apns-2]' }]);
    await screen.unmount();
    await open('/');
    expect(network.sent(UPDATE)).toHaveLength(1);
    // It is a secret: the phone's database does not have it.
    expect(disk.dump()).not.toContain('apns');
  });

  it('is sent again when the answer to it was lost', async () => {
    await notified();
    const normal = network.routes.get(UPDATE)!;
    network.on(UPDATE, () => {
      throw new TypeError('Network request failed');
    });
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    pushes.changeToken('apns-2');
    await later(0);
    network.on(UPDATE, normal);
    pushes.tokenListeners.clear();
    (await boot()).fan.start('en');
    await later(0);
    expect(phones.tokens.get('phone1')).toBe('ExponentPushToken[apns-2]');
  });

  it('is sent again by a phone that the server has forgotten', async () => {
    await notified();
    phones.known.clear();
    const { fan } = await boot();
    fan.start('en');
    await fan.follows.change([league('harare')]);
    await later(0);
    await later(0);
    const [credential = ''] = phones.known.keys();
    expect(phones.known.get(credential)).toHaveLength(2);
    expect(phones.tokens.get(credential.split('.')[0]!)).toBe(TOKEN);
  });
});

describe('the switch', () => {
  it('turning notifications off removes the token from the server, later if offline', async () => {
    await notified();
    await open('/settings');
    await flip();
    expect(phones.tokens.get('phone1')).toBeNull();
    expect(notifications()).not.toBeChecked();
    expect(screen.queryByText(/can still arrive/)).toBeNull();
    await flip();
    expect(phones.tokens.get('phone1')).toBe(TOKEN);

    offline(true);
    await flip();
    expect(notifications()).not.toBeChecked();
    expect(screen.getByText(/can still arrive/)).toBeOnTheScreen();
    expect(await pushes.arrive(goalIn('m1'))).toEqual(SILENT);
    await screen.unmount();
    // Also after a restart, and as soon as there is a connection.
    await open('/settings');
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
    expect(await pushes.arrive(goalIn('m1'))).toEqual(SILENT);
    network.down = false;
    await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
    await later(0);
    expect(phones.tokens.get('phone1')).toBeNull();
    expect(screen.queryByText(/can still arrive/)).toBeNull();
  });

  it('has the last word when it is changed while the token is being sent', async () => {
    await following(teamOf('harare', 't-dynamos'));
    let go = (): void => {};
    pushes.busy = new Promise((r) => (go = r));
    const { fan } = await boot();
    fan.start('en');
    const answered = fan.push.enablePush();
    await later(0);
    await fan.push.disablePush();
    go();
    await answered;
    await later(0);
    expect(phones.tokens.get('phone1') ?? null).toBeNull();
    expect(fan.push.state()).toMatchObject({ wanted: false, leaving: false });
  });

  /** The server does what it is told, but its answer does not arrive. */
  function loseAnswers(lost: () => Promise<never>): () => void {
    const normal = network.routes.get(UPDATE)!;
    network.on(UPDATE, async (request) => {
      await normal(request);
      return lost();
    });
    return () => network.on(UPDATE, normal);
  }

  it('on again sends the token again when the answer to off was lost', async () => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    const restore = loseAnswers(async () => {
      throw new TypeError('Network request failed');
    });
    await fan.push.disablePush();
    await later(0);
    expect(phones.tokens.get('phone1')).toBeNull();
    restore();
    await expect(fan.push.enablePush()).resolves.toBe('on');
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('on again sends the token again when the app was closed before the answer to off', async () => {
    await notified();
    const app = await boot();
    app.fan.start('en');
    await later(0);
    const restore = loseAnswers(() => new Promise(() => {}));
    await app.fan.push.disablePush();
    await later(0);
    void app.fan.push.enablePush();
    await later(0);
    expect(phones.tokens.get('phone1')).toBeNull();
    restore();
    const { fan } = await boot();
    expect(fan.push.state().wanted).toBe(true);
    fan.start('en');
    await later(0);
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('quietens the phone at once when the server cannot be told', async () => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    await fan.push.disablePush();
    await later(0);
    // The server took it: nothing more is needed.
    expect(pushes.log).not.toContain('unregister');
    expect(pushes.auto).toBe(false);
    await fan.push.enablePush();
    offline(true);
    await fan.push.disablePush();
    await later(0);
    expect(pushes.log.filter((what) => what === 'unregister')).toHaveLength(1);
    expect(fan.push.state().leaving).toBe(true);
    // The phone has given its token back, so it is asked for another one.
    offline(false);
    const before = pushes.tokenRequests.length;
    await expect(fan.push.enablePush()).resolves.toBe('on');
    expect(pushes.tokenRequests).toHaveLength(before + 1);
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it.each([0, 30_000])('stays off when a token arrives %i ms late', async (wait) => {
    await following(teamOf('harare', 't-dynamos'));
    let go = (): void => {};
    pushes.busy = new Promise((r) => (go = r));
    const { fan } = await boot();
    fan.start('en');
    const answered = fan.push.enablePush();
    await later(wait);
    await fan.push.disablePush();
    go();
    await answered;
    await later(0);
    expect(pushes.auto).toBe(false);
  });

  it('says so when the phone cannot save it', async () => {
    await notified();
    await open('/settings');
    disk.broken = /INSERT.*push/;
    await flip();
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    expect(notifications()).toBeChecked();
    expect(phones.tokens.get('phone1')).toBe(TOKEN);
  });

  it('says in words whether it is on', async () => {
    await notified();
    await open('/settings');
    expect(within(notifications()).getByText('On')).toBeOnTheScreen();
    await flip();
    expect(within(notifications()).getByText('Off')).toBeOnTheScreen();
  });

  it('is not changed by signing in or out as a scorer', async () => {
    serve();
    await notified();
    const { session, fan } = await boot();
    fan.start('en');
    await session.signIn('rudo@example.com', 'correct horse');
    await session.end();
    await later(0);
    expect(fan.push.state().wanted).toBe(true);
    expect(network.sent(UPDATE)).toEqual([]);
  });
});

describe('a tap on a notification', () => {
  it('tapping a notification opens its match, also from a closed app', async () => {
    await notified();
    await open('/settings');
    await act(async () => pushes.tap(goalIn('m1'), 'n1'));
    await later(0);
    expect(pathname()).toBe('/match/harare/m1');
    await back();
    expect(pathname()).toBe('/settings');
    await screen.unmount();

    // The phone starts the app for it, and that is slow.
    pushes.tap(goalIn('m1'), 'n2');
    disk.readMs = 2000;
    await renderRouter('./app', { initialUrl: '/' });
    await later(60_000);
    expect(pathname()).toBe('/match/harare/m1');
    await back();
    expect(pathname()).toBe('/');
    expect(router.canGoBack()).toBe(false);
  });

  it('opens its match when it comes while the app is still starting', async () => {
    disk.readMs = 2000;
    await renderRouter('./app', { initialUrl: '/' });
    await later(1000);
    await act(async () => pushes.tap(goalIn('m1'), 'n1'));
    await later(60_000);
    expect(pathname()).toBe('/match/harare/m1');
    await back();
    expect(pathname()).toBe('/');
  });

  it('a notification with an odd address opens Home', async () => {
    await open('/settings');
    await act(async () => pushes.tap({ slug: '../sign-in', fixtureId: 'm1' }, 'n1'));
    await later(0);
    expect(pathname()).toBe('/');
    expect(router.canGoBack()).toBe(false);
  });

  it('opens one page, also when the phone reports it twice, and none at the next start', async () => {
    await open('/');
    await act(async () => {
      pushes.tap(goalIn('m1'), 'n1');
      pushes.tap(goalIn('m1'), 'n1');
    });
    await later(0);
    await back();
    expect(pathname()).toBe('/');
    // Android can report it again from the list of recent apps.
    const old = goalIn('m1');
    await act(async () => pushes.tap(old, 'n1'));
    await later(0);
    expect(pathname()).toBe('/');
    await screen.unmount();
    pushes.tap(old, 'n1');
    await open('/');
    expect(pathname()).toBe('/');
    // Another one about the same match does open.
    await act(async () => pushes.tap(old, 'n2'));
    await later(0);
    expect(pathname()).toBe('/match/harare/m1');
  });

  it('does not open a match on top of itself', async () => {
    await open('/match/harare/m1');
    await act(async () => pushes.tap(goalIn('m1'), 'n1'));
    await later(0);
    await back();
    expect(pathname()).toBe('/');
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', '/match/harare/m1'],
    ['no id', { slug: 'harare' }],
    ['a list for a text', { slug: ['harare'], fixtureId: 'm1' }],
    ['a number', { slug: 'harare', fixtureId: 7 }],
    ['a path in the id', { slug: 'harare', fixtureId: '../../sign-in' }],
    ['a query in the id', { slug: 'harare', fixtureId: 'm1?x=1' }],
    ['a line end', { slug: 'harare', fixtureId: 'm1\n' }],
    ['capitals in the slug', { slug: 'Harare', fixtureId: 'm1' }],
    ['a reserved slug', { slug: 'admin', fixtureId: 'm1' }],
    ['a long id', { slug: 'harare', fixtureId: 'a'.repeat(65) }],
    ['an address', { slug: 'harare', fixtureId: 'https://example.com' }],
  ])('has no link for %s', (_, data) => {
    expect(linkFor(data)).toBeNull();
  });

  it('has a link for what the server sends', () => {
    const data = { slug: 'harare-league', fixtureId: 'cmy9s4cl6000414d2extsi440', kind: 'score' };
    expect(linkFor(data)).toBe('/match/harare-league/cmy9s4cl6000414d2extsi440');
  });
});

describe('a message while the app is in front', () => {
  it('is a quiet banner, unless its match is on screen', async () => {
    await notified();
    await open('/match/harare/m1');
    expect(await pushes.arrive(goalIn('m1'))).toEqual(SILENT);
    expect(await pushes.arrive(goalIn('m2'))).toEqual(QUIET);
    await back();
    expect(await pushes.arrive(goalIn('m1'))).toEqual(QUIET);
  });

  it('is not shown while a match is being scored', async () => {
    serve();
    await notified();
    const game = fixture('f1', 'Dynamos', 'CAPS', '2026-12-23T12:00:00.000Z');
    serve({ fixtures: [game] });
    const app = await boot();
    await app.session.signIn('rudo@example.com', 'correct horse');
    const at = Date.now();
    await app.store.savePack(ME.id, ORG.id, pack(game), { sentAt: at, receivedAt: at });
    await open(`/scoring/${ORG.id}/f1/live`);
    expect(await pushes.arrive(goalIn('m1'))).toEqual(SILENT);
  });

  it('is not shown before the app knows whether it may', async () => {
    await notified();
    disk.readMs = 2000;
    await renderRouter('./app', { initialUrl: '/' });
    expect(await pushes.arrive(goalIn('m1'))).toEqual(SILENT);
    await later(60_000);
    expect(await pushes.arrive(goalIn('m1'))).toEqual(QUIET);
  });
});

describe('Android', () => {
  const ios = Platform.OS;
  beforeEach(() => (Platform.OS = 'android'));
  afterEach(() => (Platform.OS = ios));

  it('has one channel, the one that messages without a channel use', async () => {
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    expect(pushes.channels.size).toBe(0);
    await fan.push.enablePush();
    expect([...pushes.channels]).toEqual([
      [CHANNEL, expect.objectContaining({ name: 'Match updates' })],
    ]);
    // Android shows its question only when there is one.
    expect(pushes.log.slice(0, 2)).toEqual(['channel', 'question']);
  });

  it('waits for the answer, though the phone says "denied" before it was asked', async () => {
    pushes.permission = { status: 'denied', canAskAgain: true };
    pushes.says = 'denied';
    let say = (): void => {};
    pushes.question = new Promise((r) => (say = r));
    await open(TEAM);
    await press('Follow Dynamos');
    await answer('Turn on notifications');
    expect(pushes.questions).toBe(1);
    expect(screen.getByText(ASK)).toBeOnTheScreen();
    await act(async () => say());
    await later(0);
    expect(screen.queryByText(ASK)).toBeNull();
    await screen.unmount();

    await open('/settings');
    // The switch still brings up the phone's question.
    expect(notifications()).not.toBeChecked();
    expect(screen.queryByText(/phone's settings don't allow/)).toBeNull();
    pushes.question = new Promise((r) => (say = r));
    await flip();
    expect(pushes.questions).toBe(2);
    expect(screen.queryByText(/phone's settings don't allow/)).toBeNull();
    await act(async () => say());
    await later(0);
    // After the second no it asks no more.
    expect(notifications()).not.toBeChecked();
    expect(screen.getByText(/phone's settings don't allow/)).toBeOnTheScreen();
  });
});

describe('the language', () => {
  it('reaches the server, also later', async () => {
    await following(teamOf('harare', 't-dynamos'));
    phones = serveDevices();
    phones.known.set('phone1.secret1', []);
    await open('/settings');
    expect(network.sent(UPDATE)).toEqual([]);
    offline(true);
    await fireEvent.press(screen.getByRole('radio', { name: 'chiShona' }));
    await later(0);
    offline(false);
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await later(0);
    expect(phones.locales.get('phone1')).toBe('sn');
    await screen.unmount();
    network.requests.length = 0;
    await open('/settings');
    expect(network.sent(UPDATE)).toEqual([]);
  });

  it('is sent again when it is changed back after an answer was lost', async () => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    const normal = network.routes.get(UPDATE)!;
    network.on(UPDATE, async (request) => {
      await normal(request);
      throw new TypeError('Network request failed');
    });
    fan.setLocale('sn');
    await later(0);
    expect(phones.locales.get('phone1')).toBe('sn');
    network.on(UPDATE, normal);
    fan.setLocale('en');
    await later(0);
    expect(phones.locales.get('phone1')).toBe('en');
  });

  it('registers no phone by itself', async () => {
    await open('/settings');
    await fireEvent.press(screen.getByRole('radio', { name: 'chiShona' }));
    await later(0);
    expect(network.requests).toEqual([]);
  });
});

describe('deleting my data', () => {
  const REMOVE = 'DELETE /devices/me';
  const DELETE = 'Delete my data on this phone';
  /** A phone with everything on it: follows, a token, saved pages, and scoring that waits. */
  async function full(): Promise<void> {
    serve();
    await notified();
    const app = await boot();
    await app.session.signIn('rudo@example.com', 'correct horse');
    const game = fixture('f1', 'Dynamos', 'CAPS', '2026-12-23T12:00:00.000Z');
    const at = Date.now();
    await app.store.savePack(ME.id, ORG.id, pack(game), { sentAt: at, receivedAt: at });
    await app.store.add(ME.id, 'f1', { kind: 'finish' });
    network.on('POST /orgs/*/scoring/fixtures/*/sync', { status: 503 });
    await open('/');
    await screen.unmount();
    expect(disk.dump()).toContain('t-dynamos');
    network.requests.length = 0;
  }
  const scoring = () => {
    const db = disk.raw('scoring.db');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    return tables.map(({ name }) => db.prepare(`SELECT * FROM "${String(name)}"`).all().length);
  };
  const saved = () =>
    JSON.stringify([
      disk.raw('app.db').prepare('SELECT * FROM fan_answers').all(),
      disk.raw('app.db').prepare("SELECT * FROM key_value WHERE key = 'follows'").all(),
    ]);

  it('asks first, says what goes and what stays, and leaves the scoring alone', async () => {
    await full();
    const before = scoring();
    await open('/settings');
    await press(DELETE);
    expect(network.sent(REMOVE)).toEqual([]);
    expect(screen.getByText(/what you follow.*saved pages.*registration/)).toBeOnTheScreen();
    expect(screen.getByText(/Scoring that has not been sent yet stays/)).toBeOnTheScreen();
    await answer('Cancel');
    expect(network.sent(REMOVE)).toEqual([]);

    await press(DELETE);
    await answer('Delete my data');
    await later(0);
    expect(network.sent(REMOVE)).toMatchObject([{ device: 'phone1.secret1' }]);
    expect(screen.getByText('Your data on this phone is deleted.')).toBeOnTheScreen();
    expect(phones.known.size).toBe(0);
    expect(saved()).not.toMatch(/dynamos|harare/i);
    expect([...secure.items.values()].join()).not.toContain('phone1');
    expect(notifications()).not.toBeChecked();
    expect(screen.getByText('Logged in as Rudo Moyo')).toBeOnTheScreen();
    expect(scoring()).toEqual(before);
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(1);
    await screen.unmount();

    // Nothing brings it back.
    network.requests.length = 0;
    await open('/');
    await leaveAndReturn(60 * 60_000);
    expect(screen.getByText('Your teams will be here')).toBeOnTheScreen();
    expect(network.requests.filter((r) => r.path.startsWith('/devices'))).toEqual([]);
  });

  it('deletes nothing without a connection, and says so', async () => {
    await full();
    const kept = async () => (await boot()).fan.follows.state().follows;
    const before = await kept();
    offline(true);
    await open('/settings');
    await press(DELETE);
    await answer('Delete my data');
    expect(screen.getByText(/^Nothing was deleted/)).toBeOnTheScreen();
    expect(await kept()).toEqual(before);
    expect(saved()).toMatch(/dynamos/);
    expect(notifications()).toBeChecked();
    offline(false);
    await press('Delete my data');
    await later(0);
    expect(phones.known.size).toBe(0);
    expect(saved()).not.toMatch(/dynamos/);
  });

  it('finishes at the next start what the phone could not delete', async () => {
    await full();
    await open('/settings');
    disk.broken = /DELETE FROM fan_answers/;
    await press(DELETE);
    await answer('Delete my data');
    expect(screen.getByText(/finishes that when the app starts again/)).toBeOnTheScreen();
    await screen.unmount();
    disk.broken = null;
    network.requests.length = 0;
    await open('/');
    expect(saved()).not.toMatch(/dynamos|harare/i);
    expect(network.requests.filter((r) => r.path.startsWith('/devices'))).toEqual([]);
  });

  it('finishes at the next start also when the credential could not be deleted', async () => {
    await full();
    const app = await boot();
    secure.failWrites = true;
    await expect(app.fan.erase()).resolves.toBe('partly');
    secure.failWrites = false;
    expect([...secure.items.values()].join()).toContain('phone1');
    network.requests.length = 0;
    await open('/');
    expect([...secure.items.values()].join()).not.toContain('phone1');
    expect(network.requests.filter((r) => r.path.startsWith('/devices'))).toEqual([]);
  });

  it('does not take what is followed after it, when it has to finish later', async () => {
    await full();
    const app = await boot();
    app.fan.start('en');
    disk.broken = /DELETE FROM fan_answers/;
    await expect(app.fan.erase()).resolves.toBe('partly');
    disk.broken = null;
    await app.fan.follows.change([league('harare')]);
    await later(0);
    await later(0);
    const { fan } = await boot();
    expect(fan.follows.state().follows).toEqual([league('harare')]);
    expect(disk.raw('app.db').prepare('SELECT * FROM fan_answers').all()).toEqual([]);
  });

  it('keeps what is followed offline after it, also when the app starts again', async () => {
    await full();
    const app = await boot();
    app.fan.start('en');
    disk.broken = /DELETE FROM fan_answers/;
    await expect(app.fan.erase()).resolves.toBe('partly');
    disk.broken = null;
    offline(true);
    await app.fan.follows.change([league('harare')]);
    await later(0);
    const { fan, kv } = await boot();
    expect(fan.follows.state().follows).toEqual([league('harare')]);
    expect(await kv.get('erase')).toBeNull();
    expect(disk.raw('app.db').prepare('SELECT * FROM fan_answers').all()).toEqual([]);
  });

  /** The phone could not delete the saved pages. */
  async function partly() {
    await full();
    const app = await boot();
    app.fan.start('en');
    disk.broken = /DELETE FROM fan_answers/;
    await expect(app.fan.erase()).resolves.toBe('partly');
    return app;
  }
  const pages = () => disk.raw('app.db').prepare('SELECT * FROM fan_answers').all();

  /** All is deleted, but the phone could not write what matches `broken`. */
  async function leftOver(broken: RegExp | 'credential') {
    await notified();
    const app = await boot();
    app.fan.start('en');
    await later(0);
    if (broken === 'credential') secure.failWrites = true;
    else disk.broken = broken;
    await expect(app.fan.erase()).resolves.toBe('partly');
    return app;
  }
  const FOLLOWS = /INSERT.*follows/;
  const recover = () => {
    disk.broken = null;
    secure.failWrites = false;
  };
  const followedAtServer = () => [...phones.known.values()].flat();

  it.each(['offline', 'online'])(
    'does not bring back old follows when notifications are turned on %s after it',
    async (how) => {
      const app = await leftOver(FOLLOWS);
      expect(saved()).toMatch(/dynamos/);
      recover();
      offline(how === 'offline');
      await app.fan.push.enablePush();
      await later(0);
      offline(false);
      const { fan, kv } = await boot();
      expect(fan.follows.state().follows).toEqual([]);
      expect(fan.push.state().wanted).toBe(true);
      expect(await kv.get('erase')).toBeNull();
      fan.start('en');
      await later(0);
      await later(0);
      expect(phones.tokens.size).toBe(1);
      expect(followedAtServer()).toEqual([]);
    },
  );

  it.each(['offline', 'online'])(
    'deletes the old follows later when they cannot be written again either, %s',
    async (how) => {
      const app = await leftOver(FOLLOWS);
      offline(how === 'offline');
      await app.fan.push.enablePush();
      await later(0);
      expect(await app.kv.get('erase')).toBe('gone');
      recover();
      offline(false);
      const { fan } = await boot();
      expect(fan.follows.state().follows).toEqual([]);
      expect(saved()).not.toMatch(/dynamos/);
    },
  );

  it.each([
    ['the push state', /INSERT.*push/],
    ['the credential', 'credential' as const],
  ])('finishes only the pages later once %s is deleted too', async (_, broken) => {
    const app = await leftOver(broken);
    offline(true);
    if (broken === 'credential') {
      await app.fan.follows.change([league('harare')]);
      await later(0);
    }
    expect(await app.kv.get('erase')).toBe('gone');
    recover();
    if (broken !== 'credential') await app.fan.follows.change([league('harare')]);
    // A return to the app is enough to try it again.
    else {
      app.fan.back();
      app.fan.front();
    }
    await later(0);
    expect(await app.kv.get('erase')).toBe('pages');
    expect([...secure.items.values()].join()).not.toContain('phone1');
    const { fan } = await boot();
    expect(fan.follows.state().follows).toEqual([league('harare')]);
    expect(fan.push.state().wanted).toBeNull();
  });

  it.each([
    ['a removal of the token', { wanted: false }],
    ['a token', { taken: 'another' }],
    ['a language', { locale: 'phone1 sn' }],
  ])('is not undone by %s that starts at any moment of it', async (_, due) => {
    const registered: number[] = [];
    for (let offset = 0; offset < 150; offset++) {
      resetFakes();
      await notified();
      const { kv } = await boot();
      await kv.set('push', { ...(await kv.get<object>('push')), ...due });
      const { fan } = await boot();
      const gone = fan.erase();
      for (let i = 0; i < offset; i++) await Promise.resolve();
      void fan.push.sync();
      await later(10);
      await expect(gone).resolves.toBe('done');
      if (network.sent('POST /devices').length > 0) registered.push(offset);
    }
    expect(registered).toEqual([]);
  });

  it('keeps that notifications were turned on offline after it', async () => {
    const app = await partly();
    disk.broken = null;
    offline(true);
    await app.fan.push.enablePush();
    await later(0);
    const { fan, kv } = await boot();
    expect(fan.push.state().wanted).toBe(true);
    expect(await kv.get('erase')).toBeNull();
    expect(pages()).toEqual([]);
  });

  it.each(['refused', 'never answered'])(
    'still deletes the pages that were left when the next deletion is %s',
    async (how) => {
      const app = await partly();
      await app.fan.follows.change([league('harare')]);
      await later(0);
      await later(0);
      expect(pages()).not.toEqual([]);
      network.on(REMOVE, how === 'refused' ? { status: 503 } : () => new Promise(() => {}));
      const again = app.fan.erase();
      if (how === 'refused') await expect(again).rejects.toThrow();
      await later(0);
      disk.broken = null;
      const { fan, kv } = await boot();
      expect(pages()).toEqual([]);
      expect(fan.follows.state().follows).toEqual([league('harare')]);
      fan.start('en');
      await later(0);
      expect(await kv.get('erase')).toBeNull();
    },
  );

  it.each([0, 1, 2])('is not undone by a token sent %i ms after it', async (ms) => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    network.on(UPDATE, { status: 503 });
    pushes.changeToken('apns-2');
    await later(0);
    const pause = () => new Promise<void>((r) => setTimeout(r, 10));
    const wait = () => new Promise<void>((r) => setTimeout(r, 10 + ms));
    const unknown = { status: 401, body: { message: 'devices.unauthorized' } };
    const remove = network.routes.get(REMOVE)!;
    network.on(REMOVE, async (request) => {
      const answer = await remove(request);
      await pause();
      // Writing takes the phone some time.
      disk.busy = new Promise((r) => setTimeout(r, 5));
      return answer;
    });
    network.on(UPDATE, async ({ device }) => {
      await wait();
      return device && phones.known.has(device) ? { status: 204 } : unknown;
    });
    // One try is running, and another one is due after it.
    void fan.push.sync();
    await later(0);
    void fan.push.sync();
    const gone = fan.erase();
    await later(100);
    await expect(gone).resolves.toBe('done');
    await later(60 * 60_000);
    expect(network.sent('POST /devices')).toEqual([]);
    expect([...phones.known.keys()]).toEqual([]);
    expect(pushes.log).toContain('unregister');
    expect(pushes.auto).toBe(false);
  });

  it('is not undone by what starts between the answer and the end', async () => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    await later(0);
    const remove = network.routes.get(REMOVE)!;
    let write = (): void => {};
    network.on(REMOVE, (request) => {
      // The phone is slow to write from here on.
      disk.busy = new Promise((r) => (write = r));
      return remove(request);
    });
    const gone = fan.erase();
    await later(5);
    const task = fan.device.run((phone) => phone.setFollows([teamOf('harare', 't-dynamos')]));
    const refused = expect(task).rejects.toThrow();
    await later(5);
    write();
    await refused;
    await expect(gone).resolves.toBe('done');
    await later(60 * 60_000);
    expect(network.sent('POST /devices')).toEqual([]);
    // The phone can be used again.
    await fan.follows.change([league('harare')]);
    await later(0);
    await later(0);
    expect([...phones.known.values()]).toEqual([[league('harare')]]);
  });

  it('takes along a registration that is just running', async () => {
    const { fan } = await boot();
    fan.start('en');
    const register = network.routes.get('POST /devices')!;
    network.on('POST /devices', async (request) => {
      await new Promise<void>((r) => setTimeout(r, 10));
      return register(request);
    });
    await fan.follows.change([league('harare')]);
    const gone = fan.erase();
    await later(100);
    await expect(gone).resolves.toBe('done');
    await later(60 * 60_000);
    expect(network.sent('POST /devices')).toHaveLength(1);
    expect(phones.known.size).toBe(0);
  });

  it('is not undone by an answer that is just arriving', async () => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    let go = (): void => {};
    const asked = fan.data.load(
      'site/harare',
      async () => {
        await new Promise<void>((r) => (go = r));
        return site('harare', 'Harare League');
      },
      'pull',
    );
    await later(0);
    await fan.erase();
    go();
    await asked;
    expect(fan.data.entry('site/harare').data).toBeNull();
    expect(saved()).not.toMatch(/harare/i);
  });

  it('starts again with the server when the app ended before its answer', async () => {
    await notified();
    // The server did forget the phone.
    disk.raw('app.db').exec("INSERT INTO key_value VALUES ('erase', '\"asked\"')");
    phones.known.clear();
    const { fan, kv } = await boot();
    fan.start('en');
    await later(0);
    await later(0);
    expect(fan.follows.state().follows).toHaveLength(1);
    expect([...phones.known.values()]).toEqual([fan.follows.state().follows]);
    expect(await kv.get('erase')).toBeNull();
  });

  it.each(['asked', 'askedAgain'])(
    'deletes the rest at the next start when only its last mark is missing (%s)',
    async (at) => {
      await notified();
      // The credential goes last, so all else that the phone could delete is deleted.
      disk.raw('app.db').exec(`INSERT INTO key_value VALUES ('erase', '"${at}"')`);
      secure.items.delete('device');
      phones.known.clear();
      const { fan, kv } = await boot();
      fan.start('en');
      await later(0);
      await later(0);
      expect(fan.follows.state().follows).toEqual([]);
      expect(phones.known.size).toBe(0);
      expect(saved()).not.toMatch(/dynamos/i);
      expect(await kv.get('erase')).toBeNull();
    },
  );

  it('keeps all when the credential cannot be read at that start', async () => {
    await notified();
    disk.raw('app.db').exec("INSERT INTO key_value VALUES ('erase', '\"asked\"')");
    secure.failReads = true;
    const { fan } = await boot();
    secure.failReads = false;
    expect(fan.follows.state().follows).toHaveLength(1);
  });

  const UNMARK = /DELETE FROM key_value.*erase/;
  it('does not take what is followed after it when its mark could not be deleted', async () => {
    await notified();
    const app = await boot();
    app.fan.start('en');
    await later(0);
    disk.broken = UNMARK;
    await expect(app.fan.erase()).resolves.toBe('done');
    disk.broken = null;
    await app.fan.follows.change([league('harare')]);
    await later(0);
    await later(0);
    const { fan, kv } = await boot();
    expect(fan.follows.state().follows).toEqual([league('harare')]);
    expect(await kv.get('erase')).toBeNull();
  });

  it('nor when that failed at the start that finished it', async () => {
    const before = await leftOver(FOLLOWS);
    recover();
    expect(await before.kv.get('erase')).toBe('gone');
    disk.broken = UNMARK;
    const app = await boot();
    app.fan.start('en');
    disk.broken = null;
    await app.fan.follows.change([league('harare')]);
    await later(0);
    await later(0);
    const { fan, kv } = await boot();
    expect(fan.follows.state().follows).toEqual([league('harare')]);
    expect(await kv.get('erase')).toBeNull();
  });

  it('is not undone by a list that is just being sent', async () => {
    await notified();
    const { fan } = await boot();
    fan.start('en');
    let go = (): void => {};
    network.on('PUT /devices/me/follows', async () => {
      await new Promise<void>((r) => (go = r));
      return { status: 401, body: { message: 'devices.unauthorized' } };
    });
    await fan.follows.toggle(teamOf('harare', 't-caps'));
    await later(0);
    const gone = fan.erase();
    await later(0);
    go();
    await gone;
    await later(60 * 60_000);
    expect(network.sent('POST /devices')).toEqual([]);
    expect(phones.known.size).toBe(0);
  });

  it('works for a phone that is not registered, without asking the server', async () => {
    await open('/settings');
    await press(DELETE);
    await answer('Delete my data');
    expect(screen.getByText('Your data on this phone is deleted.')).toBeOnTheScreen();
    expect(network.requests).toEqual([]);
  });

  it('lets the phone follow and be asked again afterwards', async () => {
    await notified();
    await (await boot()).fan.erase();
    await open(TEAM);
    await press('Follow Dynamos');
    expect(screen.getByText(ASK)).toBeOnTheScreen();
    expect([...phones.known.values()]).toEqual([[teamOf('harare', 't-dynamos')]]);
  });
});
