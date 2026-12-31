import type { JoinedMatch, SideKey } from '@ss/sdk';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Linking } from 'react-native';
import { boot } from '@/boot';
import { disk, network, type FakeRequest } from './fakes';
import {
  advance,
  alerts,
  button,
  FOOTBALL,
  football,
  goal,
  MINUTE,
  NETBALL,
  NOW,
  offline,
  pending,
  press,
  running,
  signedIn,
  SYNC,
} from './play';
import { JOINED, ME, org, ORG, serve, SIGN, STATE } from './server';

/** Recording for a team with a match code, without belonging to its organisation. */

const JOIN = 'POST /scoring/join';
const PACK = 'GET /orgs/*/scoring/fixtures/*';
const CODE = 'ABCD2345';
const ENDED = /^The code was cancelled or has run out/;

const text = (what: string | RegExp) => screen.queryByText(what);
const find = (name: string | RegExp) => screen.queryByRole('button', { name });
const pathname = () => (screen as unknown as { getPathname(): string }).getPathname();
const field = () => screen.getByLabelText('Match code');
const type = (code: string) => fireEvent.changeText(field(), code);

const joinedTo = (fixture = FOOTBALL, name = 'Mutare League'): JoinedMatch => ({
  org: { id: 'o9', name, timezone: 'Africa/Harare' },
  teamId: fixture.home.id,
  fixture,
});

/** The server has a match that this code opens for one team, and for nobody else. */
function standIn(side: SideKey = 'home') {
  const server = football(running());
  Object.assign(server.pack, {
    ...{ mySides: [side], teamSides: [side], everyTeam: false },
    ...{ byCode: true, orgName: 'Mutare League' },
  });
  const open = [PACK, STATE, SYNC, SIGN].map(
    (route) => [route, network.routes.get(route) as (r: FakeRequest) => never] as const,
  );
  const give = () => {
    for (const [route, answer] of open) network.on(route, answer);
    network.on(JOINED, { status: 200, body: [joinedTo()] });
  };
  /** Nobody is let in (any more). */
  const end = () => {
    for (const [route] of open) {
      network.on(route, { status: 404, body: { message: 'orgs.notFound' } });
    }
    network.on(JOINED, { status: 200, body: [] });
  };
  end();
  network.on(JOIN, ({ body }) => {
    if ((body as { code: string }).code !== CODE) {
      return { status: 404, body: { message: 'scoring.badCode' } };
    }
    give();
    return {
      status: 200,
      body: { orgId: 'o9', fixtureId: FOOTBALL.id, teamId: FOOTBALL[side].id },
    };
  });
  return { server, end, give };
}

async function open(url: string): Promise<void> {
  await renderRouter('./app', { initialUrl: url });
  await advance(100);
}
async function logIn(): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText('Email'), 'rudo@example.com');
  await fireEvent.changeText(screen.getByLabelText('Password'), 'correct horse');
  await press('Log in');
  await advance(100);
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ orgs: [], me: { ...ME, memberships: [] } });
});

it('somebody without an organisation joins with a code and records for that team', async () => {
  const { server } = standIn('home');
  await signedIn(null);
  await open('/score');
  await press('Join with a code');
  // As it was read out.
  await type('abcd-2345');
  await press('Join');
  await advance(100);
  expect(network.sent(JOIN).map((r) => r.body)).toEqual([{ code: CODE }]);
  expect(pathname()).toBe(`/scoring/o9/${FOOTBALL.id}`);
  await press('Record for Dynamos');
  await goal();
  expect(server.applied).toMatchObject([{ kind: 'event', teamId: FOOTBALL.home.id }]);
  expect(find('CAPS: Goal')).toBeNull();
  // Back is the list, not the code.
  await act(async () => router.back());
  await act(async () => router.back());
  await advance(1000);
  expect(pathname()).toBe('/score');
  expect(find(/^Dynamos v CAPS, .*Mutare League/)).not.toBeNull();
});

it('the code goes nowhere but into the request', async () => {
  standIn();
  await signedIn(null);
  await open(`/join/${CODE}`);
  // A link alone joins nothing.
  expect(network.sent(JOIN)).toEqual([]);
  await press('Join');
  await advance(100);
  const others = network.requests.filter((r) => r.path !== '/scoring/join');
  expect(others.length).toBeGreaterThan(0);
  expect(JSON.stringify(others)).not.toContain(CODE);
  expect(network.requests.map((r) => r.path).join()).not.toContain(CODE);
  expect(disk.dump()).not.toContain(CODE);
});

it.each([
  ['scoring.badCode', 404, 'This code does not work. Check the letters, or ask for a new code.'],
  [
    'scoring.otherTeam',
    409,
    "You record for the other team in this match, so you can't use this team's code",
  ],
  ['rate.limited', 429, 'Too many attempts. Try again later.'],
  ['errors.unknown', 500, 'Our server has a problem at the moment. Try again later.'],
  ['errors.unknown', 503, 'Our server has a problem at the moment. Try again later.'],
])('says why a code was not taken: %s', async (message, status, words) => {
  await signedIn(null);
  await open(`/join/${CODE}`);
  network.on(JOIN, { status, body: { message } });
  await press('Join');
  expect(alerts()).toEqual([words]);
  expect(field().props.value).toBe('ABCD-2345');
  // It says so no longer while another one is typed.
  await type('ABCD');
  expect(alerts()).toEqual([]);
});

it.each([
  ['20', 'Too many attempts. Try again in 1 minute.'],
  ['61', 'Too many attempts. Try again in 2 minutes.'],
  ['3600', 'Too many attempts. Try again in 60 minutes.'],
])('says how long to wait after too many attempts: %s seconds', async (retryAfter, words) => {
  await signedIn(null);
  await open(`/join/${CODE}`);
  network.on(JOIN, { status: 429, body: { message: 'rate.limited' }, retryAfter });
  await press('Join');
  expect(alerts()).toEqual([words]);
});

it('asks nobody about what cannot be a code, and says when there is no connection', async () => {
  standIn();
  await signedIn(null);
  await open('/join');
  await type('ABCD-234O');
  await press('Join');
  expect(alerts()).toEqual([
    'A code has 8 letters and numbers, such as ABCD-2345. It never has the letters I, L or O, nor the numbers 0 or 1.',
  ]);
  expect(network.sent(JOIN)).toEqual([]);
  offline();
  await type(CODE);
  await press('Join');
  await advance(MINUTE);
  expect(alerts()).toEqual(['No answer. You need the internet to join a match. Try again.']);
});

it('signed out: logs in and goes on to the same code', async () => {
  standIn();
  await open(`/join/${CODE}`);
  expect(find('Join')).toBeNull();
  await press('Log in to join');
  await logIn();
  expect(pathname()).toBe(`/join/${CODE}`);
  await press('Join');
  await advance(100);
  expect(find('Record for Dynamos')).not.toBeNull();
});

it('signed out: the score tab leads to it, and a typed code is still there after logging in', async () => {
  standIn();
  await open('/score');
  await press('Join with a code');
  await type('abcd 2345');
  await press('Log in to join');
  await logIn();
  expect(field().props.value).toBe('abcd 2345');
  await press('Join');
  await advance(100);
  expect(find('Record for Dynamos')).not.toBeNull();
});

it('without an account: opens the page of the website that makes one', async () => {
  const opened = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await open(`/join/${CODE}`);
  await press('No account yet?');
  // Without the code: addresses are logged.
  expect(opened.mock.calls).toEqual([['http://localhost:3000/register']]);
  opened.mockRejectedValue(new Error('No browser'));
  await press('No account yet?');
  expect(alerts()).toHaveLength(1);
});

describe('the list', () => {
  const rows = () =>
    screen
      .getAllByRole('button')
      .map((b) => String(b.props.accessibilityLabel ?? ''))
      .filter((label) => / v /.test(label));

  it('has joined matches with the others, marked with their organisation, also offline', async () => {
    serve({ orgs: [ORG], fixtures: [NETBALL] });
    network.on(JOINED, { status: 200, body: [joinedTo()] });
    await signedIn(null);
    await open('/score');
    const all = [
      expect.not.stringContaining('Harare League'),
      expect.stringMatching(/^Dynamos v CAPS, .*Mutare League/),
    ];
    expect(rows().sort((a, b) => b.localeCompare(a))).toEqual(all);
    await screen.unmount();
    offline();
    await open('/score');
    expect(rows().sort((a, b) => b.localeCompare(a))).toEqual(all);
    expect(text(/^No connection/)).toBeOnTheScreen();
  });

  it('has a match once that is also in the list of an organisation', async () => {
    serve({ orgs: [org('o9', 'Mutare League', ['TEAM_SCORER'])], fixtures: [FOOTBALL] });
    network.on(JOINED, { status: 200, body: [joinedTo()] });
    await signedIn(null);
    await open('/score');
    expect(rows()).toHaveLength(1);
  });

  it('says that nothing could be received, not that there is nothing', async () => {
    network.on(JOINED, { status: 503 });
    await signedIn(null);
    await open('/score');
    expect(text('No list on this phone yet')).toBeOnTheScreen();
    expect(find('Join with a code')).not.toBeNull();
  });

  it('nothing joined does not say that the list of the organisation is there', async () => {
    serve({ orgs: [ORG] });
    network.on('GET /orgs/*/scoring/fixtures', { status: 503 });
    await signedIn(null);
    await open('/score');
    expect(network.sent(JOINED)).not.toHaveLength(0);
    expect(text('No list on this phone yet')).toBeOnTheScreen();
  });

  it('keeps joined matches for use without a signal, and forgets them at sign-out', async () => {
    const { give } = standIn();
    give();
    await signedIn(null);
    await open('/score');
    await advance(1000);
    const { store, session } = await boot();
    expect((await store.packs(ME.id)).map((p) => p.fixture.id)).toEqual([FOOTBALL.id]);
    await act(() => session.end());
    expect(disk.dump()).not.toMatch(/Mutare|Banda|Dynamos/);
  });
});

describe('after the access has ended', () => {
  async function cancelled() {
    const all = standIn();
    all.give();
    await signedIn(null);
    await open(`/scoring/o9/${FOOTBALL.id}/live`);
    await goal();
    offline();
    await goal();
    await goal();
    expect(await pending()).toHaveLength(2);
    all.end();
    network.down = false;
    await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
    await advance(1000);
    return all;
  }

  it('the phone keeps what is unsent, says why, and stops asking', async () => {
    const { server } = await cancelled();
    expect(await pending()).toHaveLength(2);
    expect(server.applied).toHaveLength(1);
    expect(text(ENDED)).toHaveTextContent(
      "The code was cancelled or has run out, so you can no longer record this match. 2 entries on this phone don't count. What you entered stays here, and is sent if you join again with a new code.",
    );
    expect(text(/Ask an admin/)).toBeNull();
    const asked = network.requests.length;
    await advance(10 * MINUTE);
    expect(network.requests).toHaveLength(asked);
    // The list has the match still, with the name of its organisation.
    await act(async () => router.dismissTo('/score'));
    await advance(1000);
    expect(find(/^Dynamos v CAPS, .*2 to send, .*Mutare League/)).not.toBeNull();
  });

  it('they can be deleted by hand', async () => {
    await cancelled();
    await press('Delete them');
    await press('Yes, delete');
    expect(await pending()).toEqual([]);
    expect(text(ENDED)).toHaveTextContent(
      'The code was cancelled or has run out, so you can no longer record this match.',
    );
  });

  it('they are sent when somebody joins again, also with the match still open', async () => {
    const { server } = await cancelled();
    await act(async () => router.navigate(`/join/${CODE}`));
    await advance(500);
    await press('Join');
    await advance(1000);
    expect(await pending()).toEqual([]);
    expect(server.applied).toHaveLength(3);
    expect(text(ENDED)).toBeNull();
  });

  it('in the middle of a batch: what was not taken stays, with the same words', async () => {
    const all = standIn();
    all.give();
    await signedIn(null);
    await open(`/scoring/o9/${FOOTBALL.id}/live`);
    offline();
    await goal();
    await goal();
    const answer = network.routes.get(SYNC) as (r: FakeRequest) => { status: number; body: object };
    network.on(SYNC, (request) => {
      const body = request.body as { ops: { opId: string }[] };
      const [first, ...rest] = body.ops;
      const { body: given } = answer({ ...request, body: { ...body, ops: first ? [first] : [] } });
      all.end();
      const refused = rest.map(({ opId }) => ({
        ...{ opId, outcome: 'forbidden', part: 'home', error: 'scoring.teamForbidden' },
      }));
      const { results } = given as { results: object[] };
      return { status: 200, body: { ...given, results: [...results, ...refused] } };
    });
    network.down = false;
    await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
    await advance(500);
    expect(await pending()).toHaveLength(1);
    expect(text(ENDED)).not.toBeNull();
    expect(text(/Ask an admin/)).toBeNull();
    await advance(MINUTE);
    expect(await pending()).toHaveLength(1);
    expect(text(ENDED)).not.toBeNull();
  });

  it('a match that was never opened here says it as well', async () => {
    standIn();
    await signedIn(null);
    await open(`/scoring/o9/${FOOTBALL.id}`);
    expect(text(/access to this match/)).toBeOnTheScreen();
    expect(button('Join with a code')).toBeOnTheScreen();
  });
});
