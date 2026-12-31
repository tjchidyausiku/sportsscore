import type { ScoringOp } from '@ss/sdk';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { boot } from '@/boot';
import { appState, disk, network, type FakeRequest } from './fakes';
import {
  advance,
  button,
  ended,
  FOOTBALL,
  football,
  goal,
  MINUTE,
  NETBALL,
  NOW,
  offline,
  press,
  running,
  signedIn,
  start,
  SYNC,
  twice,
} from './play';
import { fixture, pack, serve, takenAnswer } from './server';

/** What waits on the phone is sent by itself, whatever page is open. */

const MATCHES = [FOOTBALL, NETBALL];
const LISTS = 'GET /orgs/*/scoring/fixtures';

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: MATCHES });
});

/** Closes the app, and opens it again on this page. */
async function restart(url = '/'): Promise<void> {
  await screen.unmount();
  network.requests.length = 0;
  await renderRouter('./app', { initialUrl: url });
  await advance(100);
}
const back = () => {
  network.down = false;
  network.state = { isConnected: true, isInternetReachable: true };
};
const opsOf = ({ body }: FakeRequest) => (body as { ops: ScoringOp[] }).ops;
const sent = () => network.sent(SYNC).flatMap(opsOf);
const waiting = async () => (await boot()).store.unsentCount('u1');
/** Signed in, with this much of each of these matches unsent, and no page open. */
async function phoneWith(...matches: [of: typeof FOOTBALL, ops: number][]): Promise<void> {
  await signedIn();
  const { store } = await boot();
  const at = Date.now();
  for (const [of, ops] of matches) {
    await store.savePack('u1', 'o1', pack(of), { sentAt: at, receivedAt: at });
    for (let i = 0; i < ops; i++) {
      await store.add('u1', of.id, {
        kind: 'event',
        type: 'goal',
        teamId: of.home.id,
        playerId: 'p1',
        period: 1,
        clockMs: i * MINUTE,
      });
    }
  }
}
const open = async (url = '/') => {
  await renderRouter('./app', { initialUrl: url });
  await advance(100);
};
const status = async (next: 'background' | 'active') => act(async () => appState.change(next));
const taken = ({ body }: FakeRequest) => takenAnswer(body, pack(FOOTBALL).state, 'Farai');

it('a match finished without a signal is sent after a restart, without opening it', async () => {
  const server = football(ended(2, 47));
  await start();
  offline();
  await press('Finish match');
  await press('Yes, finish');
  await act(async () => router.dismissTo('/'));
  await advance(1000);
  expect(await waiting()).toBe(1);
  // The server is still away when the app is opened again.
  await restart();
  expect(server.applied).toEqual([]);
  back();
  await advance(20_000);
  expect(server.applied).toMatchObject([{ kind: 'finish' }]);
  expect(server.state.status).toBe('COMPLETED');
  expect(await waiting()).toBe(0);
  // Once, and nothing more after that.
  const requests = network.sent(SYNC).length;
  await advance(10 * MINUTE);
  expect(network.sent(SYNC)).toHaveLength(requests);
});

it('is sent at once at the start, all in order', async () => {
  await phoneWith([FOOTBALL, 3], [NETBALL, 2]);
  await open('/settings');
  await advance(1000);
  expect(network.sent(SYNC)).toHaveLength(2);
  const [first] = network.sent(SYNC).filter((r) => r.path.includes(FOOTBALL.id));
  expect(opsOf(first as FakeRequest).map((op) => 'clockMs' in op && op.clockMs)).toEqual([
    0,
    MINUTE,
    2 * MINUTE,
  ]);
  expect(await waiting()).toBe(0);
});

it('of two matches that wait, one of them open, every action arrives once', async () => {
  await phoneWith([FOOTBALL, 2], [NETBALL, 2]);
  // Slow enough that both the open match and the rest would ask at the same time.
  const answer = network.routes.get(SYNC) as (r: FakeRequest) => never;
  network.on(SYNC, async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return answer(request);
  });
  await open(`/scoring/o1/${FOOTBALL.id}`);
  await advance(30_000);
  const ids = sent().map((op) => op.opId);
  expect(ids).toHaveLength(4);
  expect(new Set(ids).size).toBe(4);
  expect(await waiting()).toBe(0);
});

it('a match that is opened while it is being sent is not sent twice', async () => {
  await phoneWith([FOOTBALL, 2]);
  const answer = network.routes.get(SYNC) as (r: FakeRequest) => never;
  network.on(SYNC, async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return answer(request);
  });
  await open();
  await advance(1000);
  expect(sent()).toHaveLength(2);
  await act(async () => router.navigate(`/scoring/o1/${FOOTBALL.id}`));
  await advance(30_000);
  expect(sent()).toHaveLength(2);
  expect(screen.getByText('Up to date')).toBeOnTheScreen();
});

it('a match that is left with something unsent is sent from then on', async () => {
  const server = football(running());
  await start();
  const normal = network.routes.get(SYNC);
  network.on(SYNC, { status: 503 });
  await goal();
  await act(async () => router.dismissTo('/'));
  expect(server.applied).toEqual([]);
  network.on(SYNC, normal as never);
  await advance(20_000);
  expect(server.applied).toMatchObject([{ kind: 'event', type: 'goal' }]);
  expect(await waiting()).toBe(0);
});

it('without an answer the pauses grow to about a minute, and end when there is one', async () => {
  await phoneWith([FOOTBALL, 1]);
  network.on(SYNC, { status: 503 });
  await open();
  await advance(20_000);
  expect(network.sent(SYNC)).toHaveLength(2);
  await advance(10 * MINUTE);
  const tried = network.sent(SYNC).length;
  expect(tried).toBeGreaterThanOrEqual(9);
  expect(tried).toBeLessThanOrEqual(13);
  serve({ fixtures: MATCHES });
  await advance(75_000);
  expect(await waiting()).toBe(0);
});

it('too many requests: waits a minute, also when the app is brought back meanwhile', async () => {
  await phoneWith([FOOTBALL, 1]);
  network.on(SYNC, { status: 429 });
  await open();
  await advance(1000);
  expect(network.sent(SYNC)).toHaveLength(1);
  await status('background');
  await status('active');
  await advance(50_000);
  expect(network.sent(SYNC)).toHaveLength(1);
  await advance(30_000);
  expect(network.sent(SYNC)).toHaveLength(2);
});

it.each([
  ['taken over by another phone', taken],
  ['of an organisation that the user left', () => ({ status: 403 })],
])('a match %s is not tried in a loop, nor taken back', async (_, answer) => {
  await phoneWith([FOOTBALL, 2], [NETBALL, 1]);
  const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
  network.on(SYNC, (r) => (r.path.includes(FOOTBALL.id) ? answer(r) : normal(r)));
  const tried = () => network.sent(SYNC).filter((r) => r.path.includes(FOOTBALL.id));
  await open();
  await advance(10 * MINUTE);
  expect(tried()).toHaveLength(1);
  // The other one is not held up by it.
  expect(await waiting()).toBe(2);
  // It may be different after something has changed.
  await status('background');
  await advance(MINUTE);
  await status('active');
  await advance(MINUTE);
  expect(tried()).toHaveLength(2);
  await act(async () => network.change({ isConnected: false }));
  await act(async () => network.change({ isConnected: true }));
  await advance(MINUTE);
  expect(tried()).toHaveLength(3);
  for (const { body } of tried()) expect(body).not.toHaveProperty('take');
  // Nothing is lost.
  expect(await waiting()).toBe(2);
});

describe('a match that is open', () => {
  it.each([
    ['taken over by another phone', taken],
    ['of an organisation that the user left', () => ({ status: 403 })],
  ])('and %s is not tried in a loop either', async (_, answer) => {
    await phoneWith([FOOTBALL, 1]);
    network.on(SYNC, answer);
    await open(`/scoring/o1/${FOOTBALL.id}`);
    await advance(1000);
    const before = network.sent(SYNC).length;
    await advance(10 * MINUTE);
    expect(network.sent(SYNC)).toHaveLength(before);
    // Back in the app, it is looked at again.
    await status('background');
    await status('active');
    await advance(MINUTE);
    expect(network.sent(SYNC)).toHaveLength(before + 1);
    expect(await waiting()).toBe(1);
  });

  it('waits a minute after too many requests, also with a new action', async () => {
    football(running());
    await start();
    const normal = network.routes.get(SYNC);
    network.on(SYNC, { status: 429 });
    await goal();
    const before = network.sent(SYNC).length;
    await goal();
    await advance(50_000);
    expect(network.sent(SYNC)).toHaveLength(before);
    network.on(SYNC, normal as never);
    await advance(15_000);
    expect(await waiting()).toBe(0);
  });
});

it('one match that the server cannot answer does not hold up the others for ever', async () => {
  const many = Array.from({ length: 8 }, (_, i) =>
    fixture(`m${i}`, `Home ${i}`, `Away ${i}`, `2026-12-23T1${i}:00:00.000Z`),
  );
  serve({ fixtures: many });
  await phoneWith(...many.map((of): [typeof FOOTBALL, number] => [of, 1]));
  const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
  // The first three fail always, and three are sent at a time.
  network.on(SYNC, (r) => (/m[012]\//.test(r.path) ? { status: 500 } : normal(r)));
  await open();
  await advance(5 * MINUTE);
  expect(await waiting()).toBe(3);
});

describe('after an outage in which every match failed', () => {
  async function outage(): Promise<void> {
    const many = Array.from({ length: 8 }, (_, i) =>
      fixture(`m${i}`, `Home ${i}`, `Away ${i}`, `2026-12-23T1${i}:00:00.000Z`),
    );
    serve({ fixtures: many });
    await phoneWith(...many.map((of): [typeof FOOTBALL, number] => [of, 1]));
    const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
    network.on(SYNC, { status: 503 });
    await open('/settings');
    await advance(5 * MINUTE);
    network.on(SYNC, (r) => (/m[012]\//.test(r.path) ? { status: 500 } : normal(r)));
  }

  it('the matches that go on failing do not hold up the others', async () => {
    await outage();
    await advance(5 * MINUTE);
    expect(await waiting()).toBe(3);
  });

  it('nor when it is sent before signing out', async () => {
    await outage();
    await press('Log out');
    // Each time it goes on to those that failed longest ago.
    for (let i = 0; i < 4; i++) {
      await press('Send now');
      await advance(1000);
    }
    expect(await waiting()).toBe(3);
  });
});

it('too many requests: phones do not all come back in the same moment', async () => {
  const random = jest.spyOn(Math, 'random').mockReturnValue(0.9);
  try {
    await phoneWith([FOOTBALL, 1], [NETBALL, 1]);
    network.on(SYNC, { status: 429 });
    // One is open, which sends its own.
    await open(`/scoring/o1/${NETBALL.id}`);
    await advance(1000);
    const before = network.sent(SYNC).length;
    await advance(60_500);
    expect(network.sent(SYNC)).toHaveLength(before);
    await advance(3000);
    expect(network.sent(SYNC).length).toBeGreaterThanOrEqual(before + 2);
  } finally {
    random.mockRestore();
  }
});

it.each(['no answer', 'an answer'])(
  'a correction that is saved just after the match was closed is sent, with %s at first',
  async (first) => {
    const server = football(running());
    const goalOf = { kind: 'event' as const, type: 'goal', teamId: FOOTBALL.home.id };
    server.apply({ ...goalOf, opId: 'g1', at: 0, playerId: 'h9', period: 1, clockMs: MINUTE });
    server.applied.length = 0;
    await signedIn();
    const { sender, openMatches } = await boot();
    const stop = sender.start();
    const match = openMatches.get('u1', 'o1', FOOTBALL.id);
    const close = match.subscribe(() => {});
    await advance(1000);
    const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
    if (first === 'no answer') network.on(SYNC, { status: 503 });
    disk.readMs = 10;
    const done = match.correct({ opId: 'g1', eventId: null }, { playerId: 'h7' });
    await advance(5);
    close();
    await advance(2000);
    disk.readMs = 0;
    expect(await done).toBe(true);
    network.on(SYNC, normal);
    await advance(MINUTE);
    expect(server.applied).toHaveLength(2);
    expect(await waiting()).toBe(0);
    stop();
  },
);

it('with nothing waiting there is no request, however long and often the app is used', async () => {
  await phoneWith([FOOTBALL, 0]);
  await open();
  await advance(10 * MINUTE);
  await status('background');
  await status('active');
  await act(async () => network.change({ isConnected: false }));
  await act(async () => network.change({ isConnected: true }));
  await advance(10 * MINUTE);
  expect(network.sent(SYNC)).toEqual([]);
});

it('nothing is tried in the background, and at once on return', async () => {
  await phoneWith([FOOTBALL, 1]);
  network.on(SYNC, { status: 503 });
  await open();
  await advance(1000);
  await status('background');
  const before = network.requests.length;
  serve({ fixtures: MATCHES });
  await advance(30 * MINUTE);
  expect(network.requests).toHaveLength(before);
  await status('active');
  // Not all phones in the same moment.
  await advance(4000);
  expect(await waiting()).toBe(0);
});

it('what is on its way when the app goes to the background still counts', async () => {
  await phoneWith([FOOTBALL, 1]);
  const answer = network.routes.get(SYNC) as (r: FakeRequest) => never;
  network.on(SYNC, async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return answer(request);
  });
  await open();
  await advance(500);
  await status('background');
  await advance(3000);
  expect(network.sent(SYNC)).toHaveLength(1);
  expect(await waiting()).toBe(0);
});

it('is sent when the connection comes back', async () => {
  await phoneWith([FOOTBALL, 1]);
  offline();
  await open();
  // Long enough for the pauses to have grown.
  await advance(5 * MINUTE);
  network.down = false;
  await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
  await advance(4000);
  expect(await waiting()).toBe(0);
});

describe('the user', () => {
  it('whose session ends while it is sent ends that, and nothing is sent after', async () => {
    await phoneWith([FOOTBALL, 2], [NETBALL, 1]);
    const football = (r: FakeRequest) => r.path.includes(FOOTBALL.id);
    let answer = () => {};
    // One match gets no answer yet when the other one learns that the session is over.
    network.on(SYNC, (r) =>
      football(r)
        ? new Promise((resolve) => (answer = () => resolve({ status: 500 })))
        : new Promise((resolve) => setTimeout(() => resolve({ status: 401 }), 1000)),
    );
    network.on('POST /auth/refresh', { status: 401 });
    await open('/settings');
    await advance(500);
    expect(network.sent(SYNC)).toHaveLength(2);
    await advance(3000);
    expect(screen.queryByText(/^Logged in as/)).toBeNull();
    const before = network.sent(SYNC).length;
    await act(async () => answer());
    await status('background');
    await status('active');
    await advance(5 * MINUTE);
    expect(network.sent(SYNC)).toHaveLength(before);
    expect(await waiting()).toBe(3);
  });

  it('is sent after signing in again, and never what somebody else logged', async () => {
    await phoneWith([FOOTBALL, 1]);
    const { store, session } = await boot();
    await store.add('u2', FOOTBALL.id, { kind: 'finish' });
    await session.end();
    await open('/sign-in');
    await advance(MINUTE);
    expect(network.sent(SYNC)).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('Email'), 'rudo@example.com');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'correct horse');
    await press('Log in');
    await advance(5000);
    expect(sent()).toMatchObject([{ kind: 'event' }]);
    expect(await waiting()).toBe(0);
    expect(await store.unsentCount('u2')).toBe(1);
  });

  it('is asked at sign-out, and nothing is sent behind that question', async () => {
    await phoneWith([FOOTBALL, 2]);
    network.on(SYNC, { status: 503 });
    await open('/settings');
    await advance(1000);
    const before = network.sent(SYNC).length;
    await press('Log out');
    serve({ fixtures: MATCHES });
    await advance(5 * MINUTE);
    expect(network.sent(SYNC)).toHaveLength(before);
    expect(screen.getByText(/^2 actions are saved only on this phone/)).toBeOnTheScreen();
    // Staying, it goes on.
    await press('Cancel');
    await advance(4000);
    expect(await waiting()).toBe(0);
  });
});

describe('two taps on "Log out" in the same moment', () => {
  it('ask once, and sending goes on after Cancel', async () => {
    await phoneWith([FOOTBALL, 1]);
    network.on(SYNC, { status: 503 });
    await open('/settings');
    await advance(1000);
    await twice('Log out');
    serve({ fixtures: MATCHES });
    await press('Cancel');
    expect(button('Log out')).toBeEnabled();
    await advance(5000);
    expect(await waiting()).toBe(0);
    // It can be asked again.
    await press('Log out');
    expect(screen.queryByText(/^Logged in as/)).toBeNull();
  });
});

describe('the list of matches', () => {
  /** A live match whose finish waits, and a list that fails once it was read. */
  async function finishedHere() {
    const live = { ...FOOTBALL, status: 'LIVE' as const };
    const server = football(ended(2, 47), live);
    network.on(LISTS, { status: 200, body: [live] });
    await start('/live', live);
    const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
    network.on(SYNC, { status: 503 });
    await press('Finish match');
    await press('Yes, finish');
    await restart('/score');
    expect(screen.getByText('Finished on this phone · 1 to send')).toBeOnTheScreen();
    network.on(SYNC, normal);
    return { live, server };
  }
  const row = () => button(/^Dynamos v CAPS/).props.accessibilityLabel as string;

  it('has the result that the server answered, also when the list then fails', async () => {
    await finishedHere();
    network.on(LISTS, { status: 503 });
    await advance(20_000);
    expect(await waiting()).toBe(0);
    expect(row()).toMatch(/^Dynamos v CAPS, 0/);
    expect(screen.queryByText('Live')).toBeNull();
    // Also after a restart without a connection.
    network.down = true;
    await restart('/score');
    await advance(1000);
    expect(row()).toMatch(/^Dynamos v CAPS, 0/);
    expect(screen.queryByText('Live')).toBeNull();
  });

  it('is never plain "Live" while the list is slow', async () => {
    const { live } = await finishedHere();
    network.on(LISTS, async () => {
      await new Promise((resolve) => setTimeout(resolve, 9000));
      return { status: 200, body: [{ ...live, status: 'COMPLETED' }] };
    });
    for (let i = 0; i < 60; i++) {
      await advance(500);
      expect(screen.queryByText('Live')).toBeNull();
    }
    expect(await waiting()).toBe(0);
  });

  it('has a result that was corrected on the web later, once the list has it', async () => {
    const { live } = await finishedHere();
    network.on(LISTS, { status: 503 });
    await advance(20_000);
    expect(row()).toMatch(/^Dynamos v CAPS, 0/);
    network.on(LISTS, {
      status: 200,
      body: [{ ...live, status: 'COMPLETED', homeResult: { score: 4 }, awayResult: { score: 1 } }],
    });
    // A phone whose clock was set back must see it too.
    jest.setSystemTime(Date.now() - 3 * 60 * MINUTE);
    await status('background');
    await status('active');
    await advance(5000);
    expect(row()).toMatch(/^Dynamos v CAPS, 4/);
    await restart('/score');
    network.down = true;
    expect(row()).toMatch(/^Dynamos v CAPS, 4/);
  });

  it('loses the mark by itself, and then has the result', async () => {
    const live = { ...FOOTBALL, status: 'LIVE' as const };
    const server = football(ended(2, 47), live);
    await start('/live', live);
    offline();
    await press('Finish match');
    await press('Yes, finish');
    network.on(LISTS, () => ({
      status: 200,
      body: [
        server.state.status === 'COMPLETED'
          ? {
              ...live,
              status: 'COMPLETED',
              homeResult: { score: 0 },
              awayResult: { score: 0 },
            }
          : live,
      ],
    }));
    back();
    network.on(SYNC, { status: 503 });
    await restart('/score');
    expect(screen.getByText('Finished on this phone · 1 to send')).toBeOnTheScreen();
    expect(screen.queryByText('Live')).toBeNull();
    expect(button(/^Dynamos v CAPS.*Finished on this phone/)).toBeOnTheScreen();
    football(ended(2, 47), live);
    network.on(SYNC, ({ body }) => {
      const { ops } = body as { ops: ScoringOp[] };
      for (const op of ops) server.apply(op);
      const results = ops.map(({ opId }) => ({ opId, outcome: 'applied' }));
      return { status: 200, body: { results, state: server.answer().state } };
    });
    await advance(20_000);
    expect(screen.queryByText(/to send$/)).toBeNull();
    expect(button(/^Dynamos v CAPS, 0/)).toBeOnTheScreen();
    expect(screen.queryByText('Live')).toBeNull();
  });

  it('does not keep what it asked for just before the match was sent', async () => {
    const live = { ...FOOTBALL, status: 'LIVE' as const };
    const done = {
      ...live,
      status: 'COMPLETED' as const,
      homeResult: { score: 3 },
      awayResult: { score: 0 },
    };
    await phoneWith([live, 1]);
    const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
    let sentIt = false;
    network.on(SYNC, (request) => {
      sentIt = true;
      return normal(request);
    });
    // The list is slow, and has what was true when it was asked for.
    network.on(LISTS, async () => {
      const body = [sentIt ? done : live];
      await new Promise((resolve) => setTimeout(resolve, 4000));
      return { status: 200, body };
    });
    await open('/score');
    await advance(20_000);
    expect(button(/^Dynamos v CAPS, 3/)).toBeOnTheScreen();
    expect(screen.queryByText('Live')).toBeNull();
  });

  it('shows what the server refused', async () => {
    await phoneWith([FOOTBALL, 1]);
    const server = football(running());
    server.refuse = () => 'results.playerNotInLineup';
    await open('/score');
    await advance(2000);
    expect(screen.getByText('1 not accepted')).toBeOnTheScreen();
    expect(screen.queryByText(/to send$/)).toBeNull();
  });
});

describe('a match that an admin called off', () => {
  const POSTPONED = /^This match is postponed\. What you logged is kept on this phone/;
  const UNSENT = /^Saved on this phone · \d+ to send$/;
  /** Scores a whole match without a signal: 1-0, finished and signed by the referee. */
  async function scoredOffline() {
    const server = football();
    await start();
    offline();
    await press('Start the match');
    await goal();
    await press('End 1st half');
    await press('Yes, end it');
    await advance(600);
    await press('Start 2nd half');
    await advance(600);
    await press('End 2nd half');
    await press('Yes, end it');
    await press('Finish match');
    await press('Yes, finish');
    await press('Sign off');
    await fireEvent.press(screen.getByRole('radio', { name: 'Referee' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'R Moyo');
    await press('Sign off');
    expect(await waiting()).toBe(7);
    return server;
  }
  const kinds = (ops: ScoringOp[]) => ops.map((op) => op.kind).join(' ');
  const WHOLE = 'clock event clock clock clock finish signOff';
  function expectWhole(server: ReturnType<typeof football>) {
    expect(kinds(server.applied)).toBe(WHOLE);
    expect(server.state).toMatchObject({
      status: 'COMPLETED',
      officialScore: { home: 1, away: 0 },
      signOffs: [{ name: 'R Moyo' }],
    });
  }

  it.each(['/', `/scoring/o1/${FOOTBALL.id}`])(
    'a whole match scored offline is kept, and arrives by itself after Reinstate (%s)',
    async (page) => {
      const server = await scoredOffline();
      server.setStatus('POSTPONED');
      back();
      await restart(page);
      await advance(10 * MINUTE);
      // Calmly: about once a minute.
      const tries = network.sent(SYNC).length;
      expect(tries).toBeGreaterThanOrEqual(8);
      expect(tries).toBeLessThanOrEqual(12);
      expect(server.applied).toEqual([]);
      expect(await waiting()).toBe(7);

      server.setStatus('SCHEDULED');
      // The first answer is lost.
      const answer = network.routes.get(SYNC) as (r: FakeRequest) => never;
      network.on(SYNC, (request) => {
        answer(request);
        network.on(SYNC, answer);
        return { status: 502 };
      });
      await advance(2 * MINUTE);
      expectWhole(server);
      expect(await waiting()).toBe(0);
    },
  );

  it('says why nothing goes out, and the scorer goes on', async () => {
    const server = football();
    await start();
    offline();
    await press('Start the match');
    await goal();
    server.setStatus('POSTPONED');
    await act(async () => {
      back();
      network.change(network.state);
    });
    await advance(5 * MINUTE);
    expect(screen.getByText(POSTPONED)).toBeOnTheScreen();
    expect(screen.queryByText(/^No signal/)).toBeNull();
    expect(screen.queryByText(/^The phone is connected, but/)).toBeNull();
    expect(screen.queryByText(/can't be scored/)).toBeNull();
    expect(screen.getByText(UNSENT)).toBeOnTheScreen();
    // The match is played: nothing of it may be lost from here on either.
    await goal();
    expect(screen.getByLabelText('Dynamos 2, CAPS 0')).toBeOnTheScreen();
    expect(await waiting()).toBe(3);

    server.setStatus('SCHEDULED');
    await advance(MINUTE + 4000);
    expect(kinds(server.applied)).toBe('clock event event');
    expect(screen.queryByText(POSTPONED)).toBeNull();
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
  });

  it('without a signal the notice is the same, not that all is sent when it returns', async () => {
    const server = await scoredOffline();
    server.setStatus('CANCELLED');
    back();
    await restart();
    await advance(1000);
    offline();
    await restart(`/scoring/o1/${FOOTBALL.id}`);
    await advance(MINUTE);
    expect(
      screen.getByText(/^This match is cancelled\. What you logged is kept/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/^No signal/)).toBeNull();
  });

  it('abandoned: actions arrive at once, the clock and the end after Reinstate', async () => {
    const server = await scoredOffline();
    server.setStatus('ABANDONED');
    back();
    await restart(`/scoring/o1/${FOOTBALL.id}`);
    await advance(5000);
    expect(kinds(server.applied)).toBe('event');
    expect(
      screen.getByText(/^This match was abandoned\. Goals and other actions/),
    ).toBeOnTheScreen();
    expect(await waiting()).toBe(6);
    server.setStatus('SCHEDULED');
    await advance(MINUTE + 4000);
    expect(kinds(server.applied)).toBe('event clock clock clock clock finish signOff');
    expect(server.state).toMatchObject({ status: 'COMPLETED', signOffs: [{ name: 'R Moyo' }] });
    expect(await waiting()).toBe(0);
  });

  it('the list shows what the match is, next to what waits', async () => {
    const server = await scoredOffline();
    server.setStatus('POSTPONED');
    back();
    await restart('/score');
    network.on(LISTS, () => ({ status: 200, body: [server.pack.fixture] }));
    await advance(5000);
    expect(
      button(/^Dynamos v CAPS.*Postponed.*Finished on this phone · 7 to send/),
    ).toBeOnTheScreen();
  });

  it('signing out warns, says why it cannot be sent, and can delete it', async () => {
    const server = await scoredOffline();
    server.setStatus('POSTPONED');
    back();
    await restart('/settings');
    await advance(1000);
    await press('Log out');
    expect(screen.getByText(/^7 actions are saved only on this phone/)).toBeOnTheScreen();
    await press('Send now');
    await advance(1000);
    expect(
      screen.getByText(/because a match is postponed, cancelled or abandoned/),
    ).toBeOnTheScreen();
    expect(await waiting()).toBe(7);
    await press('Delete them');
    await advance(1000);
    expect(await waiting()).toBe(0);
    expect(server.applied).toEqual([]);
  });
});
