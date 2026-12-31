import { router } from 'expo-router';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { Dimensions, StyleSheet } from 'react-native';
import { boot } from '@/boot';
import { appState, live, network } from './fakes';
import {
  confirmed,
  ended,
  goal,
  match,
  message,
  NOT_PUBLIC,
  playing,
  PREMIER,
  provisional,
  serveDevices,
  serveSites,
  site,
  standings,
  type FanSite,
} from './fan-server';
import {
  button,
  cards,
  choose,
  following,
  headings,
  later,
  league,
  leaveAndReturn,
  NOW,
  open,
  pathname,
  press,
  pull,
  teamOf,
} from './fan-play';

const LISTS = 'GET /public/sites/*/fixtures';
const LIVE = playing(match('live', 'Dynamos', 'CAPS', '2026-12-23T11:50:00.000Z'), [1, 0], 3);
const TODAY = match('today', 'Ngezi', 'Herentals', '2026-12-23T15:00:00.000Z');
const NEXT = match('next', 'Dynamos', 'Ngezi', '2026-12-27T13:00:00.000Z');
const PAST = ended(match('past', 'CAPS', 'Triangle', '2026-12-20T13:00:00.000Z'), [2, 1]);
const OLDER = ended(match('older', 'Ngezi', 'CAPS', '2026-12-13T13:00:00.000Z'), [0, 0]);
/** A screen reader reads the rows instead. */
const HIDDEN = { includeHiddenElements: true };
let harare: FanSite;
let byo: FanSite;
let sites: FanSite[];

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  harare = {
    site: site('harare', 'Harare League'),
    fixtures: [LIVE, TODAY, NEXT, PAST, OLDER],
  };
  byo = {
    site: site('byo', 'Bulawayo Schools'),
    fixtures: [
      { ...match('school', 'Milton', 'Falcon', '2026-12-23T12:30:00.000Z'), divisionId: 'd9' },
    ],
  };
  sites = serveSites(harare, byo);
});

describe('Home', () => {
  it('leads to Find the first time, and asks nothing', async () => {
    await open('/');
    expect(screen.getByText('Your teams will be here')).toBeOnTheScreen();
    expect(network.requests).toEqual([]);
    await press('Find a club or league');
    expect(pathname()).toBe('/find');
  });

  it('has what is live, today, next and the latest results, each match once', async () => {
    await following(teamOf('harare', 't-dynamos'), teamOf('harare', 't-caps'), league('harare'));
    await open('/');
    expect(headings().filter((h) => h !== 'Home')).toEqual([
      'Live now',
      'Today',
      'Next matches',
      'Latest results',
    ]);
    expect(cards().map((label) => label.split(',')[0])).toEqual([
      'Dynamos v CAPS',
      'Ngezi v Herentals',
      'Dynamos v Ngezi',
      'CAPS v Triangle',
      'Ngezi v CAPS',
    ]);
    expect(cards()[0]).toMatch(/1 – 0.*Live, 1st half/);
    expect(cards()[1]).toContain('Today, 17:00');
    expect(cards()[2]).toContain('Sun 27 Dec, 15:00');
    expect(cards()[3]).toContain('2 – 1');
    await press(/^Dynamos v CAPS/);
    expect(pathname()).toBe('/match/harare/live');
  });

  it('asks for only the matches of one team, and once for many', async () => {
    await following(teamOf('harare', 't-dynamos'));
    await open('/');
    expect(network.sent(LISTS).map((r) => r.path)).toEqual([
      expect.stringMatching(/view=upcoming.*teamId=t-dynamos|teamId=t-dynamos.*view=upcoming/),
      expect.stringMatching(/view=results.*teamId=t-dynamos|teamId=t-dynamos.*view=results/),
    ]);
    expect(cards()).toHaveLength(2);
    await screen.unmount();

    const many = ['caps', 'ngezi', 'herentals', 'triangle', 'others'];
    await following(...many.map((name) => teamOf('harare', `t-${name}`)));
    await open('/');
    expect(network.sent(LISTS)).toHaveLength(2);
    expect(cards()).toHaveLength(5);
  });

  it('makes no storm of requests on every return to the front', async () => {
    await following(teamOf('harare', 't-dynamos'), league('byo'));
    await open('/');
    const first = network.requests.length;
    await leaveAndReturn(1000);
    await leaveAndReturn(1000);
    expect(network.requests).toHaveLength(first);
    await leaveAndReturn(5 * 60_000);
    // The lists again, but not the name and the seasons.
    expect(network.requests.length - first).toBe(network.sent(LISTS).length / 2);
  });

  it('shows what changes while it is open, also a match whose kickoff passes', async () => {
    await following(teamOf('byo', 't-milton'));
    await open('/');
    expect(headings()).toContain('Today');
    expect(live.sockets).toHaveLength(0);
    await later(25 * 60_000);
    expect([...live.socket().watched.keys()]).toEqual(['school']);
    const school = byo.fixtures![0]!;
    await act(async () => live.socket().send(message('byo', playing(school, [0, 1], 2))));
    expect(headings()).toContain('Live now');
    expect(cards()[0]).toContain('0 – 1');
    await act(async () => live.socket().send(message('byo', ended(school, [3, 1]))));
    expect(headings()).toContain('Latest results');
    expect(cards()[0]).toContain('3 – 1');
    await later(1000);
    expect(live.open()).toHaveLength(0);
  });

  it('fetches a match that becomes live when there is no socket', async () => {
    await following(teamOf('byo', 't-milton'));
    await open('/');
    byo.fixtures = [playing(byo.fixtures![0]!, [2, 2], 5)];
    await later(35 * 60_000);
    expect(cards()[0]).toMatch(/2 – 2.*Live/);
  });

  it('says which results are provisional, and follows them after what is in play', async () => {
    const at = (day: number) => `2026-12-${day}T13:00:00.000Z`;
    const old = provisional(match('old', 'Ngezi', 'Triangle', at(22)), [2, 2]);
    harare.fixtures = [
      old,
      confirmed(match('sure', 'CAPS', 'Herentals', at(19)), [1, 0]),
      match('soon', 'Dynamos', 'CAPS', '2026-12-23T12:05:00.000Z'),
      playing(match('now', 'Last', 'One', '2026-12-23T11:58:00.000Z'), [0, 0], 1),
    ];
    await following(league('harare'));
    await open('/');
    const card = (name: string) => cards().find((text) => text.startsWith(name));
    expect(card('Ngezi v Triangle')).toMatch(/2 – 2, Full time, Provisional, /);
    expect(screen.getAllByText('Provisional')).toHaveLength(1);
    expect(card('CAPS v Herentals')).not.toMatch(/Full time|Confirmed/);
    expect([...live.socket().watched.keys()]).toEqual(['now', 'soon', 'old']);
    await act(async () => live.socket().send(message('harare', confirmed(old, [2, 2], 10))));
    expect(card('Ngezi v Triangle')).not.toMatch(/Provisional/);
    expect([...live.socket().watched.keys()]).toEqual(['now', 'soon']);
  });

  it('fetches many provisional results without the socket, each of them, and nothing else', async () => {
    const teams = ['A', 'B', 'C', 'D', 'E'];
    const all = teams.map((x, i) =>
      match(`p${i}`, `Home ${x}`, `Away ${x}`, `2026-12-23T0${i}:00:00.000Z`),
    );
    harare.fixtures = all.map((m) => provisional(m, [1, 0]));
    await open('/org/harare');
    await choose('Results');
    expect(screen.getAllByText('Provisional')).toHaveLength(5);
    await act(async () => live.socket().status('offline'));
    network.requests.length = 0;
    harare.fixtures = all.map((m) => confirmed(m, [1, 0], 10));
    await later(45_000);
    expect(cards()).toHaveLength(5);
    expect(screen.queryAllByText('Provisional')).toHaveLength(0);
    expect(network.requests.filter((r) => r.path.includes('upcoming'))).toEqual([]);
  });

  it('each gets its turn when the list of results does not hold them', async () => {
    const all = Array.from({ length: 5 }, (_, i) =>
      match(`p${i}`, `Home ${i}`, `Away ${i}`, `2026-12-23T0${i}:00:00.000Z`),
    );
    harare.fixtures = all.map((m) => provisional(m, [1, 0]));
    await open('/org/harare');
    await choose('Results');
    await act(async () => live.socket().status('offline'));
    // The three that go first, the latest, stay as they are.
    harare.fixtures = all.map((m, i) => (i < 2 ? confirmed : provisional)(m, [1, 0], 10));
    network.on(LISTS, { status: 200, body: { items: [], nextCursor: null } });
    network.requests.length = 0;
    await later(85_000);
    expect(screen.queryAllByText('Provisional')).toHaveLength(3);
    // Three a time.
    expect(network.sent('GET /public/sites/*/fixtures/*').length).toBeLessThanOrEqual(3 * 4);
  });

  it('a list follows a provisional result until 24 hours after its kickoff', async () => {
    const day = provisional(match('day', 'Ngezi', 'Triangle', '2026-12-22T12:10:00.000Z'), [2, 2]);
    const past = provisional(match('past', 'CAPS', 'Triangle', '2026-12-22T11:00:00.000Z'), [1, 0]);
    harare.fixtures = [day, past];
    await open('/org/harare');
    await choose('Results');
    expect(screen.getAllByText('Provisional')).toHaveLength(2);
    expect([...live.socket().watched.keys()]).toEqual(['day']);
    await later(11 * 60_000);
    expect(live.open()).toHaveLength(0);
    network.requests.length = 0;
    await later(2 * 60_000);
    expect(network.requests).toEqual([]);
    // The page of the match goes on.
    await press(/^Ngezi v Triangle/);
    expect([...live.socket().watched.keys()]).toEqual(['day']);
  });

  it('results that nobody confirms do not take the place of a match to come', async () => {
    const at = '2026-12-20T13:00:00.000Z';
    const stuck = Array.from({ length: 10 }, (_, i) =>
      provisional(match(`s${i}`, `Home ${i}`, `Away ${i}`, at), [1, 0]),
    );
    harare.fixtures = [...stuck, NEXT];
    const ids = harare.fixtures.map(({ id }) => id);
    await following(
      ...ids.map((targetId) => ({ slug: 'harare', kind: 'FIXTURE' as const, targetId })),
    );
    await open('/');
    // Nothing was known of any of them the first time, so the first ten were asked for.
    await leaveAndReturn(5 * 60_000);
    expect(cards().map((label) => label.split(',')[0])).toContain('Dynamos v Ngezi');
  });

  it('asks again for a followed match whose result is provisional', async () => {
    const one = match('one', 'Ngezi', 'Triangle', '2026-12-20T13:00:00.000Z');
    harare.fixtures = [provisional(one, [2, 2])];
    await following({ slug: 'harare', kind: 'FIXTURE', targetId: 'one' });
    await open('/');
    expect(cards()[0]).toMatch(/Provisional/);
    harare.fixtures = [confirmed(one, [2, 2], 10)];
    await leaveAndReturn(5 * 60_000);
    expect(cards()[0]).toMatch(/2 – 2/);
    expect(cards()[0]).not.toMatch(/Provisional/);
    const asked = network.requests.length;
    await leaveAndReturn(5 * 60_000);
    expect(network.requests).toHaveLength(asked);
  });

  it('watches 50 matches at most, those in play first', async () => {
    const soon = Array.from({ length: 60 }, (_, i) =>
      match(`m${i}`, `Home ${i}`, `Away ${i}`, '2026-12-23T11:55:00.000Z'),
    );
    harare.fixtures = [
      ...soon,
      playing(match('z', 'Last', 'One', '2026-12-23T11:58:00.000Z'), [0, 0], 1),
    ];
    // Of several divisions: then all matches are fetched as one long list.
    const divisions = ['d1', 'd2', 'd3'].map((id) => ({ id, name: id }));
    harare.competitions = [{ ...PREMIER, seasons: [{ ...PREMIER.seasons[0]!, divisions }] }];
    await following(league('harare'));
    await open('/');
    expect(live.socket().watched.size).toBe(50);
    expect(live.socket().watched.has('z')).toBe(true);
  });

  it('one organisation that fails does not hide the others', async () => {
    await following(league('harare'), league('byo', 'c1'));
    byo.fixtures![0]!.divisionId = 'd1';
    const normal = network.routes.get(LISTS);
    network.on(LISTS, (request) =>
      request.path.includes('/byo/') ? { status: 503 } : normal!(request),
    );
    await open('/');
    expect(cards()).toHaveLength(5);
    expect(screen.getByText(/^Matches of Bulawayo Schools could not be updated/)).toBeOnTheScreen();
    network.on(LISTS, normal!);
    await pull();
    expect(cards()).toHaveLength(6);
    expect(screen.queryByText(/could not be updated/)).toBeNull();
  });

  const outage = () => {
    const routes = [LISTS, 'GET /public/sites/*', 'GET /public/sites/*/competitions'];
    const normal = routes.map((route) => [route, network.routes.get(route)!] as const);
    for (const route of routes) network.on(route, { status: 503 });
    return () => normal.forEach(([route, answer]) => network.on(route, answer));
  };

  it('recovers at once when the connection returns, however recent the last try', async () => {
    await following(league('harare'));
    const repair = outage();
    await open('/');
    expect(screen.getByText('Not on this phone yet')).toBeOnTheScreen();
    repair();
    await act(async () => network.change({ isConnected: false }));
    await act(async () => network.change({ isConnected: true }));
    await later(0);
    expect(cards()).toHaveLength(5);
  });

  it('recovers when the socket is back, though the network of the phone never changed', async () => {
    await following(league('harare'));
    await open('/');
    const repair = outage();
    await pull();
    await act(async () => live.socket().status('offline'));
    await later(6 * 60_000);
    expect(screen.getByText(/could not be updated/)).toBeOnTheScreen();
    repair();
    await act(async () => live.socket().status('online'));
    await later(5000);
    expect(screen.queryByText(/could not be updated/)).toBeNull();
  });

  it('tries again by itself, with growing pauses, and only in front', async () => {
    await following(teamOf('byo', 't-milton'));
    const repair = outage();
    await open('/');
    const tries = () => network.requests.length;
    const after = [];
    for (let minute = 0; minute < 10; minute += 1) {
      const before = tries();
      await later(60_000);
      after.push(tries() - before);
    }
    // Three requests a try: often at first, then no more than one try a minute.
    expect(after[0]).toBeGreaterThanOrEqual(6);
    expect(Math.max(...after.slice(4))).toBeLessThanOrEqual(6);
    await act(async () => appState.change('background'));
    const before = tries();
    await later(10 * 60_000);
    expect(tries()).toBe(before);
    repair();
    await act(async () => appState.change('active'));
    await later(0);
    expect(cards()).toHaveLength(1);
  });

  it('never says "No matches yet" for what it could not ask', async () => {
    await following(teamOf('byo', 't-milton'));
    // Another page was told to be quiet, so Home does not even ask.
    network.on('GET /public/sites/*/teams/*', { status: 429, body: { message: 'rate.limited' } });
    await open('/team/byo/t-falcon');
    network.requests.length = 0;
    await act(async () => router.back());
    await later(0);
    expect(network.requests).toEqual([]);
    expect(screen.queryByText('No matches yet')).toBeNull();
    expect(button('Try again')).toBeOnTheScreen();
    await later(75_000);
    expect(cards()).toHaveLength(1);
  });

  it('tries again by itself what failed, also the name of an organisation', async () => {
    await following(league('harare'));
    await open('/');
    const normal = network.routes.get('GET /public/sites/*')!;
    network.on('GET /public/sites/*', { status: 503 });
    await pull();
    expect(screen.getByText(/^This could not be updated/)).toBeOnTheScreen();
    network.on('GET /public/sites/*', normal);
    await later(3 * 60_000);
    expect(screen.queryByText(/could not be updated/)).toBeNull();
  });

  it('with no connection the last data shows with its age', async () => {
    await following(league('harare'));
    await open('/');
    await screen.unmount();
    network.down = true;
    network.state = { isConnected: false, isInternetReachable: false };
    jest.setSystemTime(NOW.getTime() + 60 * 60_000);
    await open('/');
    expect(cards()).toHaveLength(5);
    expect(screen.getByText(/^No connection. This is from 23 Dec, \d\d:00/)).toBeOnTheScreen();
  });

  it('a first visit with no connection explains itself', async () => {
    await following(league('harare'));
    network.down = true;
    await open('/');
    expect(screen.getByText('Not on this phone yet')).toBeOnTheScreen();
    network.down = false;
    await press('Try again');
    expect(cards()).toHaveLength(5);
  });

  it('a site unpublished since the last visit is removed from Home, with a message', async () => {
    await following(league('harare'), teamOf('byo', 't-milton'));
    await open('/');
    expect(cards()).toHaveLength(6);
    await screen.unmount();

    sites.splice(0, 1);
    await open('/');
    expect(screen.getByText('Harare League is no longer public')).toBeOnTheScreen();
    expect(cards().map((label) => label.split(',')[0])).toEqual(['Milton v Falcon']);
    const { fan } = await boot();
    expect(fan.follows.state().follows).toHaveLength(2);
    await screen.unmount();

    // Once.
    await open('/');
    expect(screen.queryByText(/is no longer public/)).toBeNull();
    await screen.unmount();

    sites.unshift(harare);
    await open('/');
    await later(1000);
    expect(cards()).toHaveLength(6);
  });

  it('keeps everything when the server only fails', async () => {
    await following(league('harare'));
    await open('/');
    for (const route of [LISTS, 'GET /public/sites/*', 'GET /public/sites/*/competitions']) {
      network.on(route, { status: 500 });
    }
    await pull();
    expect(cards()).toHaveLength(5);
    expect(screen.queryByText(/is no longer public/)).toBeNull();
  });

  it('shows a match that is followed by itself', async () => {
    await following({ slug: 'harare', kind: 'FIXTURE', targetId: 'today' });
    await open('/');
    expect(cards().map((label) => label.split(',')[0])).toEqual(['Ngezi v Herentals']);
    expect(network.sent(LISTS)).toEqual([]);
  });

  it('names the zone of each match when the phone is in another one', async () => {
    harare.site.timezone = 'Pacific/Auckland';
    await following(teamOf('harare', 't-herentals'));
    await open('/');
    // It is after midnight there already.
    expect(cards()[0]).toContain('Today, 04:00');
    expect(cards()[0]).toContain('Auckland time');
  });
});

describe('Find', () => {
  const DIRECTORY = 'GET /public/directory';
  const item = (slug: string, name: string) => ({ slug, name, type: 'LEAGUE', logoUrl: null });
  const queries = () =>
    network.sent(DIRECTORY).map((r) => new URLSearchParams(r.path.split('?')[1]).get('q'));
  const type = (text: string) =>
    fireEvent.changeText(screen.getByLabelText('Name of a club or league'), text);

  it('searches as one types, after a pause, and leads to the page', async () => {
    network.on(DIRECTORY, ({ path }) => ({
      status: 200,
      body: {
        items: path.includes('q=') ? [item('harare', 'Harare League')] : [],
        nextCursor: null,
      },
    }));
    await open('/find');
    await type('h');
    await later(200);
    await type('ha');
    await later(200);
    await type('har');
    await later(299);
    expect(queries().filter(Boolean)).toEqual([]);
    await later(1);
    expect(queries().filter(Boolean)).toEqual(['har']);
    await press(/^Harare League/);
    expect(pathname()).toBe('/org/harare');
  });

  it('ignores an answer that is out of date', async () => {
    const answers = new Map<string, () => void>();
    network.on(DIRECTORY, ({ path }) => {
      const q = new URLSearchParams(path.split('?')[1]).get('q') ?? '';
      return new Promise((r) =>
        answers.set(q, () =>
          r({ status: 200, body: { items: [item(`x${q}`, `Result ${q}`)], nextCursor: null } }),
        ),
      );
    });
    await open('/find');
    await type('one');
    await later(300);
    await type('two');
    await later(300);
    await act(async () => answers.get('two')?.());
    await act(async () => answers.get('one')?.());
    await act(async () => answers.get('')?.());
    await later(0);
    expect(screen.getByText('Result two')).toBeOnTheScreen();
    expect(screen.queryByText('Result one')).toBeNull();
  });

  it('takes 100 characters at most', async () => {
    network.on(DIRECTORY, { status: 200, body: { items: [], nextCursor: null } });
    await open('/find');
    await type('x'.repeat(140));
    await later(300);
    expect(queries().at(-1)).toHaveLength(100);
  });

  it('gets the next page on scrolling, once', async () => {
    network.on(DIRECTORY, async ({ path }) => {
      await new Promise((r) => setTimeout(r, 100));
      return path.includes('cursor=c2')
        ? {
            status: 200,
            body: { items: [item('second', 'Second'), item('first', 'First')], nextCursor: null },
          }
        : { status: 200, body: { items: [item('first', 'First')], nextCursor: 'c2' } };
    });
    await open('/find');
    await later(100);
    const [list] = screen.container.queryAll((e) => e.props.onScroll !== undefined);
    const end = {
      nativeEvent: {
        contentOffset: { y: 900, x: 0 },
        contentSize: { height: 1000, width: 320 },
        layoutMeasurement: { height: 500, width: 320 },
      },
    };
    await fireEvent(list!, 'contentSizeChange', 320, 1000);
    // The list takes note of its first items a moment after they came.
    await later(60);
    await fireEvent.scroll(list!, end);
    await later(60);
    await fireEvent.scroll(list!, end);
    await fireEvent.scroll(list!, end);
    await later(200);
    expect(screen.getAllByRole('button', { name: /^First/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Second/ })).toBeOnTheScreen();
    expect(network.sent(DIRECTORY)).toHaveLength(2);
  });

  it('says so when there is nothing', async () => {
    network.on(DIRECTORY, { status: 200, body: { items: [], nextCursor: null } });
    await open('/find');
    await type('  zzz ');
    await later(300);
    expect(screen.getByText('Nothing found')).toBeOnTheScreen();
    expect(screen.getByText(/“zzz”/)).toBeOnTheScreen();
  });

  it('explains itself without a connection', async () => {
    network.down = true;
    network.state = { isConnected: false };
    await open('/find');
    expect(screen.getByText('Searching needs a connection')).toBeOnTheScreen();
    network.down = false;
    network.on(DIRECTORY, {
      status: 200,
      body: { items: [item('first', 'First')], nextCursor: null },
    });
    await press('Try again');
    expect(screen.getByText('First')).toBeOnTheScreen();
  });
});

describe('an organisation', () => {
  const TWO = [
    {
      ...PREMIER,
      seasons: [
        {
          ...PREMIER.seasons[0]!,
          divisions: [
            { id: 'd1', name: 'Division One' },
            { id: 'd2', name: 'Division Two' },
          ],
        },
        {
          id: 's0',
          name: '2025/26',
          startsOn: '2025-09-01',
          endsOn: '2026-05-31',
          current: false,
          divisions: [{ id: 'd0', name: 'Division One' }],
        },
      ],
    },
    { ...PREMIER, id: 'c2', name: 'Cup', seasons: [] },
  ];
  const TABLE = 'GET /public/sites/*/divisions/*/standings';
  const BOARDS = 'GET /public/sites/*/divisions/*/leaders';

  const list = () => boot().then(({ fan }) => fan.follows.state().follows);

  it('follows its competitions one by one, in a sheet that is out of the way', async () => {
    harare.competitions = TWO;
    serveDevices();
    await open('/org/harare');
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    await press('Follow Harare League');
    await later(500);
    const tick = async (name: string) => {
      await fireEvent.press(screen.getByRole('checkbox', { name }));
      await later(1000);
    };
    await tick('All competitions');
    expect(await list()).toEqual([league('harare', 'c1'), league('harare', 'c2')]);
    await tick('Cup');
    expect(await list()).toEqual([league('harare', 'c1')]);
    await press('Close');
    expect(screen.getByText('Following 1 of 2')).toBeOnTheScreen();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('follows the only competition with one tap', async () => {
    serveDevices();
    await open('/org/harare');
    await press('Follow Harare League');
    expect(await list()).toEqual([league('harare', 'c1')]);
  });

  it.each([
    [320, 1, '25%'],
    [390, 1.2, '25%'],
    [320, 1.4, '50%'],
    [320, 3.1, '100%'],
  ])('at %s points and text size %s a section takes %s of the row', async (width, scale, share) => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width, height: 844, scale: 3, fontScale: scale });
    await open('/org/harare');
    for (const name of ['Matches', 'Tables', 'Leaders', 'News']) {
      const style = screen.getByRole('radio', { name }).props.style as object;
      expect(StyleSheet.flatten(style)).toMatchObject({ width: share, minHeight: 48 });
    }
    size.mockRestore();
  });

  it('only the chosen section has a line below it, whatever the colours', async () => {
    await open('/org/harare');
    const lined = () =>
      ['Matches', 'Tables', 'Leaders', 'News'].filter((name) => {
        const style = StyleSheet.flatten(screen.getByRole('radio', { name }).props.style as object);
        return (style as { borderBottomColor?: string }).borderBottomColor !== 'transparent';
      });
    expect(lined()).toEqual(['Matches']);
    await choose('Tables');
    expect(lined()).toEqual(['Tables']);
  });

  it('has its tagline in short at the top, and all about it at the end', async () => {
    harare.site = { ...harare.site, tagline: 'Since 1980', about: 'All of our story.' };
    await open('/org/harare');
    expect(screen.getByText('League · Since 1980')).toBeOnTheScreen();
    expect(headings().at(-1)).toBe('About');
    expect(screen.getByText('All of our story.')).toBeOnTheScreen();
  });

  it('says in words that 200 is the most', async () => {
    await following(...Array.from({ length: 200 }, (_, i) => teamOf('byo', `t${i}`)));
    await open('/org/harare');
    await press('Follow Harare League');
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    expect(screen.getByText(/^You can follow 200 teams/)).toBeOnTheScreen();
  });

  it('has its matches, upcoming and results', async () => {
    await open('/org/harare');
    expect(cards().map((label) => label.split(',')[0])).toEqual([
      'Dynamos v CAPS',
      'Ngezi v Herentals',
      'Dynamos v Ngezi',
    ]);
    await choose('Results');
    expect(cards().map((label) => label.split(',')[0])).toEqual([
      'CAPS v Triangle',
      'Ngezi v CAPS',
    ]);
  });

  it('has a table that scrolls sideways beside the names', async () => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width: 320, height: 640, scale: 2, fontScale: 1 });
    network.on(TABLE, { status: 200, body: standings(['Dynamos', 'Ngezi']) });
    await open('/org/harare');
    await choose('Tables');
    const row = button(/^1, Dynamos/);
    expect(row.props.accessibilityLabel).toBe('1, Dynamos, Played 2, Points 9');
    expect(screen.getByTestId('numbers', HIDDEN)).toBeOnTheScreen();
    expect(screen.getByText('P: Played · PTS: Points', HIDDEN)).toBeOnTheScreen();
    await fireEvent.press(row);
    expect(pathname()).toBe('/team/harare/t-dynamos');
    size.mockRestore();
  });

  it('writes the table out below the names when the text is large', async () => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width: 320, height: 640, scale: 2, fontScale: 2.5 });
    network.on(TABLE, { status: 200, body: standings(['Dynamos', 'Ngezi']) });
    await open('/org/harare');
    await choose('Tables');
    expect(screen.queryByTestId('numbers', HIDDEN)).toBeNull();
    expect(screen.getByText('Played 2 · Points 9')).toBeOnTheScreen();
    size.mockRestore();
  });

  it.each([
    ['one counts', { includesProvisional: true }, 1],
    ['there is no table yet', { includesProvisional: true, tables: null }, 0],
    ['none counts', {}, 0],
    ['the answer is an old one', { includesProvisional: undefined }, 0],
  ])('says below the table whether provisional results count: %s', async (_, over, shown) => {
    const body = { ...standings(['Dynamos', 'Ngezi']), ...over };
    network.on(TABLE, { status: 200, body });
    await open('/org/harare');
    await choose('Tables');
    expect(screen.queryAllByText('Includes provisional results')).toHaveLength(shown);
  });

  it('says what the organisers changed in the table', async () => {
    const adjustments = [{ teamId: 't-ngezi', column: 'PTS', delta: -3 }];
    network.on(TABLE, { status: 200, body: { ...standings(['Dynamos', 'Ngezi']), adjustments } });
    await open('/org/harare');
    await choose('Tables');
    expect(button(/^2, Ngezi.*3 points deducted/)).toBeOnTheScreen();
  });

  it('lets one choose the season and the division', async () => {
    harare.competitions = TWO;
    network.on(TABLE, ({ path }) => ({
      status: 200,
      body: standings([path.includes('/d0/') ? 'Champions' : 'Dynamos']),
    }));
    await open('/org/harare');
    await choose('Tables');
    expect(button(/^1, Dynamos/)).toBeOnTheScreen();
    await press(/^Season and division: Premier, Division One, 2026\/27/);
    await later(500);
    // By sight too, and not by colour alone: a tick, as the other lists of the app have.
    const ticks = (name: RegExp) =>
      screen.getByRole('radio', { name }).queryAll((e) => e.props.accessibilityElementsHidden)
        .length;
    expect([ticks(/Division One, 2026/), ticks(/Division Two/), ticks(/2025/)]).toEqual([1, 0, 0]);
    await choose(/2025\/26/);
    expect(button(/^1, Champions/)).toBeOnTheScreen();
  });

  it('leaves out a leaders board without rows, and explains when there is none', async () => {
    const row = { rank: 1, player: { id: 'p1', name: 'Tino Banda' }, team: LIVE.home, value: 7 };
    network.on(BOARDS, {
      status: 200,
      body: {
        boards: [
          { stat: 'goals', labelKey: 'sports.football.leader.goals', rows: [row] },
          { stat: 'assists', labelKey: 'sports.football.leader.assists', rows: [] },
        ],
      },
    });
    await open('/org/harare');
    await choose('Leaders');
    expect(headings()).toContain('Goals');
    expect(headings()).not.toContain('Assists');
    expect(button('1, Tino Banda, Dynamos: 7')).toBeOnTheScreen();
    await screen.unmount();
    network.on(BOARDS, { status: 200, body: { boards: [] } });
    await later(60_000);
    await open('/org/harare');
    await choose('Leaders');
    expect(screen.getByText('No leading players yet')).toBeOnTheScreen();
  });

  it('has its news', async () => {
    const post = {
      slug: 'reopens',
      title: 'The park reopens',
      excerpt: 'Soon.',
      publishedAt: '2026-12-22T23:30:00.000Z',
    };
    network.on('GET /public/sites/*/news', {
      status: 200,
      body: { items: [post], nextCursor: null },
    });
    await open('/org/harare');
    await choose('News');
    // Half past one at night on the 23rd in Harare.
    expect(screen.getByText(/Wed 23 Dec/)).toBeOnTheScreen();
    await press(/^The park reopens/);
    expect(pathname()).toBe('/news/harare/reopens');
  });
});

describe('titles', () => {
  it('stay whole at the largest text size', async () => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width: 320, height: 568, scale: 2, fontScale: 3.1 });
    await open('/team/harare/t-dynamos');
    const title = screen.getByRole('header', { name: 'Dynamos' });
    const style = StyleSheet.flatten(title.props.style) as { fontSize: number };
    expect(title.props.allowFontScaling).toBe(false);
    expect(style.fontSize).toBeCloseTo(24 * 1.6);
    await act(async () => router.back());
    // The title in the bar, which is 44 high, and the label of the tab.
    const texts = screen.getAllByText('Home').map(({ props }) => ({
      scaled: props.allowFontScaling as boolean,
      ...(StyleSheet.flatten(props.style as never) as { fontSize: number; fontWeight: string }),
    }));
    const bar = texts.find(({ fontWeight }) => fontWeight === '700');
    expect(bar?.scaled).toBe(false);
    expect(bar?.fontSize).toBeCloseTo(24 * 1.3);
    size.mockRestore();
  });
});

describe('a team', () => {
  it('shows its matches and squad, and can be followed', async () => {
    network.on('GET /public/sites/*/teams/*', {
      status: 200,
      body: {
        ...LIVE.home,
        sport: 'football',
        homeVenue: { name: 'Rufaro', address: null },
        divisions: [],
        squad: [{ player: { id: 'p1', name: 'Tino Banda' }, shirtNumber: 9, position: 'FWD' }],
      },
    });
    const phones = serveDevices();
    await open('/team/harare/t-dynamos');
    expect(cards()).toHaveLength(2);
    expect(screen.getByText('9 Tino Banda')).toBeOnTheScreen();
    expect(screen.getByText('Forward')).toBeOnTheScreen();
    await press('Follow Dynamos');
    await later(0);
    expect([...phones.known.values()]).toEqual([[teamOf('harare', 't-dynamos')]]);
  });

  it('a double tap follows once', async () => {
    serveDevices();
    await open('/team/harare/t-dynamos');
    const follow = button('Follow Dynamos');
    await act(async () => {
      follow.props.onClick?.({ stopPropagation() {}, persist() {} });
      follow.props.onClick?.({ stopPropagation() {}, persist() {} });
    });
    await later(0);
    expect(screen.getByText('Following')).toBeOnTheScreen();
  });

  it('that cannot be saved as followed says so', async () => {
    await open('/team/harare/t-dynamos');
    const { disk } = jest.requireActual<typeof import('./fakes')>('./fakes');
    disk.broken = /INTO key_value/;
    await press('Follow Dynamos');
    expect(screen.getByText(/^This phone could not save or read/)).toBeOnTheScreen();
    expect(button('Follow Dynamos')).toBeOnTheScreen();
  });
});

describe('every page of a fan', () => {
  const PAGES = ['/', '/find', '/org/harare', '/team/harare/t-dynamos', '/match/harare/live'];

  it.each(PAGES)('%s: what can be pressed is at least 48 by 48', async (page) => {
    network.on('GET /public/directory', {
      status: 200,
      body: { items: [{ ...harare.site }], nextCursor: null },
    });
    harare.competitions = [PREMIER, { ...PREMIER, id: 'c2', name: 'Cup' }];
    harare.matches = { live: { timeline: [goal(3, 'home', null)] } };
    await following(league('harare'));
    await open(page);
    const pressable = ['button', 'radio', 'checkbox', 'link'].flatMap((role) =>
      screen.queryAllByRole(role as 'button'),
    );
    const own = pressable.filter((e) => !/, tab, /.test(String(e.props.accessibilityLabel)));
    expect(own.length).toBeGreaterThan(0);
    for (const element of own) {
      const style = StyleSheet.flatten(element.props.style) as Record<string, number>;
      expect([element.props.accessibilityLabel, style.minHeight]).toEqual([
        element.props.accessibilityLabel,
        expect.any(Number),
      ]);
      expect(style.minHeight).toBeGreaterThanOrEqual(48);
      expect(style.minWidth ?? 0).toBeGreaterThanOrEqual(48);
    }
  });

  it('sends no session, not even for a scorer who is signed in', async () => {
    const { serve } = jest.requireActual<typeof import('./server')>('./server');
    serve();
    await (await boot()).session.signIn('rudo@example.com', 'correct horse');
    await following(league('harare'));
    await open('/');
    const asked = network.requests.filter((r) => r.path.startsWith('/public'));
    expect(asked.length).toBeGreaterThan(2);
    expect(asked.every((r) => r.token === null && r.device === 'phone1.secret1')).toBe(true);
  });

  it('explains a site that is not public', async () => {
    network.on('GET /public/sites/*', NOT_PUBLIC);
    await open('/org/harare');
    expect(screen.getByText('This page is not public')).toBeOnTheScreen();
  });
});
