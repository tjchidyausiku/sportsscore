import { router } from 'expo-router';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { AccessibilityInfo, Dimensions, Linking, StyleSheet } from 'react-native';
import { appState, live, network } from './fakes';
import {
  confirmed,
  ended,
  goal,
  match,
  message,
  NOT_PUBLIC,
  playing,
  provisional,
  serveDevices,
  serveSites,
  site,
  type FanSite,
} from './fan-server';
import { button, later, leaveAndReturn, NOW, open, pathname, press } from './fan-play';

const GAME = match('f1', 'Dynamos', 'CAPS', '2026-12-23T11:50:00.000Z');
const PAGE = '/match/harare/f1';
const ONE = 'GET /public/sites/*/fixtures/*';
let harare: FanSite;

const score = () => screen.getByTestId('score').props.accessibilityLabel as string;
const clock = () => screen.getByTestId('clock').props.children as string;
const send = (...args: Parameters<typeof message>) =>
  act(async () => live.socket().send(message(...args)));
const status = (to: 'online' | 'offline' | 'connecting') =>
  act(async () => live.socket().status(to));

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  harare = { site: site('harare', 'Harare League'), fixtures: [playing(GAME, [0, 0], 1)] };
  serveSites(harare);
  serveDevices();
});

describe('a live match', () => {
  it('a live message updates score and timeline without a reload', async () => {
    await open(PAGE);
    expect(score()).toBe('Dynamos 0, CAPS 0');
    const asked = network.requests.length;
    await status('online');
    await send('harare', playing(GAME, [1, 0], 2), [goal(12, 'home', 'Tino Banda')]);
    expect(score()).toBe('Dynamos 1, CAPS 0');
    expect(screen.getByText("Goal, Tino Banda, 12'")).toBeOnTheScreen();
    expect(network.requests).toHaveLength(asked);
  });

  it('an older message never replaces a newer one', async () => {
    await open(PAGE);
    await send('harare', playing(GAME, [2, 0], 5));
    await send('harare', playing(GAME, [1, 0], 4));
    expect(score()).toBe('Dynamos 2, CAPS 0');
  });

  it('the clock counts on between messages', async () => {
    await open(PAGE);
    expect(clock()).toBe('10:00');
    await later(5000);
    expect(clock()).toBe('10:05');
    // The phone's clock is set, by hand or by the network.
    jest.setSystemTime(NOW.getTime() + 5 * 60 * 60_000);
    await later(1000);
    expect(clock()).toBe('10:06');
  });

  it('is right on a phone whose own clock is hours wrong', async () => {
    const asOf = '2026-12-23T07:00:00.000Z';
    harare.fixtures = [playing(GAME, [0, 0], 1, { asOf })];
    await open(PAGE);
    expect(clock()).toBe('10:00');
  });

  it('the clock stops when `running` is false', async () => {
    await open(PAGE);
    const still = { running: false, elapsedMs: 47 * 60_000, periodEnded: true };
    await send('harare', playing(GAME, [0, 0], 2, still));
    await later(9000);
    expect(clock()).toBe('47:00');
    expect(screen.getByText('1st half ended')).toBeOnTheScreen();
  });

  it('the clock counts down in a sport that does', async () => {
    const netball = { ...GAME, sport: 'netball' };
    harare.fixtures = [playing(netball, [4, 3], 1, { period: 2, elapsedMs: 60_000 })];
    await open(PAGE);
    expect(clock()).toBe('14:00');
    await later(1000);
    expect(clock()).toBe('13:59');
    expect(screen.getByText('Quarter 2')).toBeOnTheScreen();
  });

  it('shows the score alone when nobody keeps the clock, or the sport is new', async () => {
    harare.fixtures = [playing(GAME, [1, 1], 1, { period: 0, running: false, elapsedMs: 0 })];
    await open(PAGE);
    expect(score()).toBe('Dynamos 1, CAPS 1');
    expect(screen.queryByTestId('clock')).toBeNull();
    await send('harare', playing({ ...GAME, sport: 'chess' }, [2, 1], 2));
    expect(score()).toBe('Dynamos 2, CAPS 1');
    expect(screen.queryByTestId('clock')).toBeNull();
  });

  it('announces a change of the score, and not the ticks', async () => {
    await open(PAGE);
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    announce.mockClear();
    await later(5000);
    await send('harare', playing(GAME, [0, 0], 2));
    expect(announce).not.toHaveBeenCalled();
    await send('harare', playing(GAME, [1, 0], 3));
    await later(5000);
    expect(announce.mock.calls).toEqual([['Dynamos 1, CAPS 0', { queue: true }]]);
  });
});

describe('a result that two teams still have to confirm', () => {
  const HINT = 'Provisional: the result still has to be confirmed.';
  const label = () => screen.queryByText(/Provisional|Confirmed/);

  it('says so in words next to "Full time", with what it means', async () => {
    harare.fixtures = [provisional(GAME, [2, 1])];
    await open(PAGE);
    expect(screen.getByText('Full time · Provisional')).toBeOnTheScreen();
    expect(screen.getByText(HINT)).toBeOnTheScreen();
  });

  it('is followed while the page is open, and no longer than it is provisional', async () => {
    await open(PAGE);
    await send('harare', provisional(GAME, [2, 1], 5));
    await later(60_000);
    expect(screen.getByText('Full time · Provisional')).toBeOnTheScreen();
    expect([...live.socket().watched.keys()]).toEqual(['f1']);
    await send('harare', confirmed(GAME, [2, 1], 6));
    expect(screen.getByText('Full time · Confirmed')).toBeOnTheScreen();
    expect(screen.queryByText(HINT)).toBeNull();
    await later(1000);
    expect(live.open()).toHaveLength(0);
  });

  it('is followed too when the page is opened long after the match', async () => {
    const old = { ...GAME, kickoffAt: '2026-12-13T13:00:00.000Z' };
    harare.fixtures = [provisional(old, [2, 1])];
    await open(PAGE);
    expect([...live.socket().watched.keys()]).toEqual(['f1']);
    await status('offline');
    harare.fixtures = [confirmed(old, [2, 1], 10)];
    await later(45_000);
    expect(screen.getByText('Full time · Confirmed')).toBeOnTheScreen();
  });

  it('an old cached match without the field shows no label', async () => {
    const old: Partial<ReturnType<typeof match>> = ended(GAME, [2, 1]);
    delete old.verification;
    harare.fixtures = [old as typeof GAME];
    await open(PAGE);
    expect(score()).toBe('Dynamos 2, CAPS 1');
    expect(label()).toBeNull();
    await later(2000);
    await screen.unmount();
    network.down = true;
    await open(PAGE);
    expect(score()).toBe('Dynamos 2, CAPS 1');
    expect(label()).toBeNull();
    expect(live.sockets).toHaveLength(0);
  });

  it('nor does one with a word that this app does not know', async () => {
    harare.fixtures = [{ ...ended(GAME, [2, 1]), verification: 'appealed' as never }];
    await open(PAGE);
    expect(label()).toBeNull();
  });

  it('is no news when it changes or is confirmed; a change of a confirmed one is, once', async () => {
    await open(PAGE);
    await send('harare', playing(GAME, [1, 0], 2));
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    announce.mockClear();
    await send('harare', provisional(GAME, [1, 0], 3));
    await send('harare', provisional(GAME, [2, 0], 4));
    await send('harare', confirmed(GAME, [3, 0], 5));
    expect(announce).not.toHaveBeenCalled();
    harare.fixtures = [provisional(GAME, [3, 1], 6)];
    await leaveAndReturn(60_000);
    await send('harare', provisional(GAME, [3, 2], 7));
    expect(announce.mock.calls).toEqual([['Dynamos 3, CAPS 1', { queue: true }]]);
  });
});

describe('the connection for live scores', () => {
  afterEach(() => jest.restoreAllMocks());

  it('when the socket is down, live matches are fetched every 30 seconds', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    await open(PAGE);
    await status('offline');
    const before = network.sent(ONE).length;
    harare.fixtures = [playing(GAME, [3, 0], 4)];
    await later(29_000);
    expect(network.sent(ONE)).toHaveLength(before);
    await later(1500);
    expect(network.sent(ONE)).toHaveLength(before + 1);
    expect(score()).toBe('Dynamos 3, CAPS 0');
    await later(30_000);
    expect(network.sent(ONE)).toHaveLength(before + 2);
    await status('online');
    await later(120_000);
    expect(network.sent(ONE)).toHaveLength(before + 2);
  });

  it('not by all phones at the same moment: each waits another time, each time', async () => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(0);
    await open(PAGE);
    await status('offline');
    const before = network.sent(ONE).length;
    const fetched = () => network.sent(ONE).length - before;
    await later(19_500);
    expect(fetched()).toBe(0);
    random.mockReturnValue(0.99);
    await later(1000);
    expect(fetched()).toBe(1);
    await later(38_000);
    expect(fetched()).toBe(1);
    await later(2000);
    expect(fetched()).toBe(2);
  });

  it('and not in the background', async () => {
    await open(PAGE);
    await status('offline');
    await act(async () => appState.change('background'));
    const before = network.requests.length;
    await later(5 * 60_000);
    expect(network.requests).toHaveLength(before);
    expect(live.open()).toHaveLength(0);
  });

  it('is one, and closed when no such match is on screen', async () => {
    await open(PAGE);
    expect([...live.socket().watched]).toEqual([['f1', 'harare']]);
    await press('Team: Dynamos');
    await later(1000);
    expect(pathname()).toBe('/team/harare/t-dynamos');
    // The page of the team has the same match, over the same connection.
    expect(live.sockets).toHaveLength(1);
    expect([...live.socket().watched]).toEqual([['f1', 'harare']]);
  });

  it('is not made for a match that is over or far off', async () => {
    harare.fixtures = [ended(GAME, [2, 1])];
    await open(PAGE);
    await later(60_000);
    expect(live.sockets).toHaveLength(0);
    await screen.unmount();
    harare.fixtures = [{ ...GAME, kickoffAt: '2026-12-27T13:00:00.000Z' }];
    await open(PAGE);
    await later(60_000);
    expect(live.sockets).toHaveLength(0);
  });

  it('is there by itself when the kickoff is near', async () => {
    harare.fixtures = [{ ...GAME, kickoffAt: '2026-12-23T13:00:00.000Z' }];
    await open(PAGE);
    expect(live.sockets).toHaveLength(0);
    await later(55 * 60_000);
    expect([...live.socket().watched.keys()]).toEqual(['f1']);
    await send('harare', playing(GAME, [0, 0], 1, { elapsedMs: 0 }));
    expect(clock()).toBe('00:00');
  });

  it('is made anew when the network changes and when the app returns', async () => {
    network.state = { ...network.state, type: 'WIFI' as never };
    await open(PAGE);
    await status('online');
    await act(async () => network.change({ ...network.state, type: 'CELLULAR' as never }));
    expect(live.sockets).toHaveLength(2);
    expect([...live.socket().watched.keys()]).toEqual(['f1']);
    await leaveAndReturn(1000);
    expect(live.sockets).toHaveLength(3);
    expect([...live.socket().watched.keys()]).toEqual(['f1']);
  });

  it('counts the time that the phone was asleep', async () => {
    await open(PAGE);
    await act(async () => appState.change('background'));
    network.down = true;
    // The monotonic clock of a phone stands still while it sleeps.
    jest.setSystemTime(NOW.getTime() + 10 * 60_000);
    await act(async () => appState.change('active'));
    await later(300);
    expect(clock()).toBe('20:00');
  });
});

describe('what a match page says', () => {
  it('times show in the organisation’s timezone', async () => {
    harare.site.timezone = 'Pacific/Kiritimati';
    harare.fixtures = [{ ...GAME, kickoffAt: '2026-12-23T13:00:00.000Z' }];
    await open(PAGE);
    // 14 hours ahead of UTC: there Thursday has begun, so this is not tomorrow.
    expect(screen.getByText('Today, 03:00')).toBeOnTheScreen();
    expect(screen.getByText('Kiritimati time')).toBeOnTheScreen();
    expect(screen.getByText('Rufaro')).toBeOnTheScreen();
    expect(screen.getByText('Mbare, Harare')).toBeOnTheScreen();
  });

  it('does not name the zone when the phone is in it', async () => {
    harare.site.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await open(PAGE);
    expect(screen.queryByText(/ time$/)).toBeNull();
  });

  it('shows a time also when this phone does not know the timezone', async () => {
    harare.site.timezone = 'Mars/Olympus';
    await open(PAGE);
    expect(screen.getByText('Today, 11:50')).toBeOnTheScreen();
  });

  it('an unnamed player shows as a shirt number, or "Player"', async () => {
    const entry = { starter: true, position: null };
    harare.matches = {
      f1: {
        timeline: [
          goal(3, 'home', null),
          goal(9, 'home', 'Tino Banda'),
          {
            ...goal(20, 'away', null),
            type: 'penaltyTry',
            labelKey: 'sports.rugby.action.penaltyTry',
          },
        ],
        lineups: {
          home: [
            { ...entry, shirtNumber: 9, player: { id: 'p-Tino Banda', name: 'Tino Banda' } },
            { ...entry, shirtNumber: 10, player: null },
            { ...entry, shirtNumber: null, player: null, position: 'GK' },
          ],
          away: [],
        },
      },
    };
    await open(PAGE);
    expect(screen.getByText("Goal, Player, 3'")).toBeOnTheScreen();
    expect(screen.getByText("Goal, 9 Tino Banda, 9'")).toBeOnTheScreen();
    expect(screen.getByText('9 Tino Banda')).toBeOnTheScreen();
    expect(screen.getByText('Number 10')).toBeOnTheScreen();
    expect(screen.getByText('Player')).toBeOnTheScreen();
    expect(screen.getByText('Goalkeeper')).toBeOnTheScreen();
  });

  it.each([
    ['POSTPONED', 'Postponed'],
    ['CANCELLED', 'Cancelled'],
    ['ABANDONED', 'Abandoned'],
  ] as const)('%s in words', async (state, words) => {
    harare.fixtures = [{ ...GAME, status: state }];
    await open(PAGE);
    expect(screen.getByText(words)).toBeOnTheScreen();
  });

  it('a final score, and what the score of an abandoned match was', async () => {
    harare.fixtures = [{ ...ended(GAME, [2, 1]), status: 'ABANDONED' }];
    await open(PAGE);
    expect(score()).toBe('Dynamos 2, CAPS 1');
    expect(screen.getByText('Abandoned')).toBeOnTheScreen();
  });

  it('names the teams once by sight, and in a heading for a screen reader', async () => {
    await open(PAGE);
    expect(screen.getByRole('header', { name: 'Dynamos v CAPS' })).toHaveTextContent('v');
    expect(screen.getAllByText('Dynamos')).toHaveLength(1);
    expect(screen.queryByText('Dynamos v CAPS')).toBeNull();
  });

  it.each([
    [320, 3.1],
    [390, 3.1],
    [320, 1],
  ])('cuts no number at %s points and text size %s', async (width, fontScale) => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width, height: 844, scale: 3, fontScale });
    harare.fixtures = [playing(GAME, [120, 118], 1, { elapsedMs: 120 * 60_000 })];
    await open(PAGE);
    expect(clock()).toBe('120:00');
    // The page and the card leave this much; a bold digit is 0.65 of the size, a colon 0.24.
    const room = width - 2 * 16 - 2 * 12;
    const sizeOf = (element: { props: Record<string, unknown> }) => {
      expect(element.props.allowFontScaling).toBe(false);
      return (StyleSheet.flatten(element.props.style as never) as { fontSize: number }).fontSize;
    };
    const time = sizeOf(screen.getByTestId('clock'));
    expect(time * (5 * 0.65 + 0.24)).toBeLessThanOrEqual(room);
    expect(time).toBeGreaterThanOrEqual(34);
    const points = sizeOf(screen.getByText('120 – 118'));
    expect(points * (6 * 0.65 + 0.58 + 2 * 0.2)).toBeLessThanOrEqual(room);
    size.mockRestore();
  });

  it('explains itself after "too many requests", and asks again when that is over', async () => {
    network.on(ONE, { status: 429, body: { message: 'rate.limited' } });
    await open(PAGE);
    await later(1000);
    serveSites(harare);
    await act(async () => router.push('/team/harare/t-dynamos'));
    await later(0);
    expect(button('Try again')).toBeOnTheScreen();
    const before = network.sent('GET /public/sites/*/teams/*').length;
    await later(58_000);
    expect(network.sent('GET /public/sites/*/teams/*')).toHaveLength(before);
    await later(13_000);
    expect(screen.getByRole('header', { name: 'Dynamos' })).toBeOnTheScreen();
  });

  it('can be followed, and no longer', async () => {
    const phones = serveDevices();
    await open(PAGE);
    await press('Follow Dynamos v CAPS');
    expect(screen.getByText('Following')).toBeOnTheScreen();
    await later(0);
    const sent = () => [...phones.known.values()].at(-1);
    expect(sent()).toEqual([{ slug: 'harare', kind: 'FIXTURE', targetId: 'f1' }]);
    await later(1000);
    await press(/^Following Dynamos v CAPS/);
    await later(1000);
    expect(sent()).toEqual([]);
  });
});

describe('without a connection', () => {
  it('with no connection the last data shows with its age', async () => {
    await open(PAGE);
    await later(2000);
    await screen.unmount();
    network.down = true;
    network.state = { isConnected: false, isInternetReachable: false };
    jest.setSystemTime(NOW.getTime() + 10 * 60_000);
    await open(PAGE);
    expect(score()).toBe('Dynamos 0, CAPS 0');
    expect(screen.getByText(/^No connection. This is from 23 Dec, \d\d:00/)).toBeOnTheScreen();
    expect(clock()).toBe('20:00');
  });

  it('a clock from the phone does not run far past the end of its period', async () => {
    await open(PAGE);
    await later(2000);
    await screen.unmount();
    network.down = true;
    jest.setSystemTime(NOW.getTime() + 26 * 60 * 60_000);
    await open(PAGE);
    expect(clock()).toBe('45:00');
  });

  it('a first visit with no connection explains itself', async () => {
    network.down = true;
    network.state = { isConnected: false, isInternetReachable: false };
    await open(PAGE);
    expect(screen.getByText('Not on this phone yet')).toBeOnTheScreen();
    expect(screen.getByText(/^There is no connection/)).toBeOnTheScreen();
    network.down = false;
    await press('Try again');
    expect(score()).toBe('Dynamos 0, CAPS 0');
  });

  it('is brought up to date when the connection returns', async () => {
    network.down = true;
    network.state = { isConnected: false, isInternetReachable: false };
    await open(PAGE);
    await later(20_000);
    network.down = false;
    await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
    await later(0);
    expect(score()).toBe('Dynamos 0, CAPS 0');
  });
});

it('a page recovers by itself while it stays open, though nothing else changes', async () => {
  network.on(ONE, { status: 503 });
  await open(PAGE);
  expect(button('Try again')).toBeOnTheScreen();
  await later(60_000);
  serveSites(harare);
  // The pauses are random: the last try before this can be followed by one of almost 100 s.
  await later(105_000);
  expect(score()).toBe('Dynamos 0, CAPS 0');
});

describe('a link that leads nowhere', () => {
  it.each([
    ['/match/Harare/f1', 'This link does not work'],
    ['/match/harare/..%2Fx', 'This link does not work'],
    ['/match/harare/a%20b', 'This link does not work'],
    ['/team/ha_rare/t1', 'This link does not work'],
    ['/org/x', 'This link does not work'],
    ['/news/harare/..%2F..%2Fme', 'This link does not work'],
    ['/nothing/here', 'This link does not work'],
    ['/match/harare/gone', 'This match is not there any more'],
    ['/match/nobody/f1', 'This page is not public'],
    ['/org/nobody', 'This page is not public'],
  ])('%s explains itself and leads Home', async (link, text) => {
    await open(link);
    expect(screen.getByText(text)).toBeOnTheScreen();
    const asked = network.requests.map((r) => r.path).join();
    expect(asked).not.toMatch(/%|\.\.|Harare/);
    await press('Go to Home');
    expect(pathname()).toBe('/');
  });

  it('opens with the tabs behind it, also when the app starts with it', async () => {
    // `renderRouter` takes a path; this is what the router makes of a link from outside.
    const { extractExpoPathFromURL } = jest.requireActual<{
      extractExpoPathFromURL(prefixes: string[], url: string): string;
    }>('expo-router/build/fork/extractPathFromURL');
    const path = extractExpoPathFromURL([], 'sportsscore://match/harare/f1');
    expect(path).toBe('match/harare/f1');
    await open(`/${path}`);
    expect(score()).toBe('Dynamos 0, CAPS 0');
    const bars = screen.container.queryAll((e) => e.type === 'RNSScreenStackHeaderConfig');
    expect(bars).toHaveLength(2);
    await act(async () => router.back());
    expect(pathname()).toBe('/');
  });

  it('a site that is taken offline while it is open explains itself', async () => {
    await open(PAGE);
    network.on('GET /public/sites/*', NOT_PUBLIC);
    network.on(ONE, NOT_PUBLIC);
    await leaveAndReturn(60_000);
    expect(screen.getByText('This page is not public')).toBeOnTheScreen();
  });
});

describe('a news post', () => {
  const POST = {
    slug: 'reopens',
    title: 'The park reopens',
    body: 'Tickets: https://example.com/a?b=1.\n<b>Bold</b> <script>x</script> javascript:alert(1) tel:123\nftp://x.org http://example.org',
    publishedAt: '2026-12-23T08:17:42.383Z',
  };

  it('shows its body as text, and opens only web links, outside the app', async () => {
    network.on('GET /public/sites/*/news/*', { status: 200, body: POST });
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await open('/news/harare/reopens');
    expect(screen.getByRole('header', { name: POST.title })).toBeOnTheScreen();
    expect(screen.getByText(/<b>Bold<\/b> <script>x<\/script>/)).toBeOnTheScreen();
    const links = screen.getAllByRole('link').map((l) => l.props.accessibilityLabel as string);
    expect(links).toEqual(['https://example.com/a?b=1', 'http://example.org']);
    await fireEvent.press(screen.getAllByRole('link')[0]!);
    expect(openURL.mock.calls).toEqual([['https://example.com/a?b=1']]);
    expect(screen.container.queryAll((e) => /WebView|Image/.test(e.type))).toEqual([]);
  });

  it('says so when a link cannot be opened', async () => {
    network.on('GET /public/sites/*/news/*', { status: 200, body: POST });
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('No browser'));
    await open('/news/harare/reopens');
    await fireEvent.press(screen.getAllByRole('link')[0]!);
    expect(await screen.findByText(/^This link could not be opened/)).toBeOnTheScreen();
  });

  it('that is gone says so', async () => {
    network.on('GET /public/sites/*/news/*', { status: 404, body: { message: 'news.notFound' } });
    await open('/news/harare/reopens');
    expect(screen.getByText('This news post is not there any more')).toBeOnTheScreen();
    expect(button('Go to Home')).toBeOnTheScreen();
  });
});
