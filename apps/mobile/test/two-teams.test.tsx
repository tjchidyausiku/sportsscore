import type { SideKey } from '@ss/sdk';
import { router } from 'expo-router';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { AccessibilityInfo, Dimensions, StyleSheet, type ViewStyle } from 'react-native';
import { boot } from '@/boot';
import { palettes } from '@/theme';
import { network } from './fakes';
import {
  advance,
  alerts,
  button,
  clocks,
  clockText,
  ended,
  events,
  FOOTBALL,
  football,
  goal,
  MINUTE,
  NOW,
  offline,
  open,
  pending,
  press,
  running,
  score,
  signedIn,
  start,
  SYNC,
} from './play';
import { ME, org, pair, serve, STATE } from './server';

/** Two teams, each with its own phone. This one is the app; the other one is `phoneOf`. */

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL] });
});

const find = (name: string | RegExp) => screen.queryByRole('button', { name });
const text = (what: string | RegExp) => screen.queryByText(what);
const team = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const labels = () =>
  screen.getAllByRole('button').map((b) => String(b.props.accessibilityLabel ?? ''));
const store = async () => (await boot()).store;
const chosen = async () => (await store()).sides('u1', FOOTBALL.id);
const taken = () =>
  network.sent(SYNC).flatMap(({ body }) => (body as { take?: string[] }).take ?? []);
const covered = () =>
  network.sent(SYNC).flatMap(({ body }) => (body as { cover?: string[] }).cover ?? []);
const back = () =>
  act(async () => {
    network.down = false;
    network.change({ isConnected: true, isInternetReachable: true });
  });
const cut = () =>
  act(async () => {
    network.down = true;
    network.change({ isConnected: false, isInternetReachable: false });
  });

const PACK = 'GET /orgs/*/scoring/fixtures/*';
/** The answers of this route are lost until the returned function is called. */
function failing(route: string, status = 503): () => void {
  const normal = network.routes.get(route) as never;
  network.on(route, { status, body: { message: 'x' } });
  return () => network.on(route, normal);
}

/** Linked to these teams, as a team scorer. */
function linked(server: ReturnType<typeof football>, ...sides: SideKey[]) {
  serveAs('TEAM_SCORER');
  Object.assign(server.pack, { mySides: sides, teamSides: sides });
  return server;
}
/** After `football`, whose answers stay. */
function serveAs(role: 'TEAM_SCORER' | 'TEAM_MANAGER'): void {
  network.on('GET /orgs', { status: 200, body: [org('o1', 'Harare League', [role])] });
}
const homeGoal = {
  kind: 'event' as const,
  type: 'goal',
  teamId: FOOTBALL.home.id,
  playerId: 'h9',
  period: 1,
  clockMs: 5 * MINUTE,
};
const awayGoal = { ...homeGoal, teamId: FOOTBALL.away.id, playerId: 'a4' };
const clock = (more: object = {}) => ({
  kind: 'clock' as const,
  period: 1,
  running: true,
  periodEnded: false,
  elapsedMs: 0,
  ...more,
});

describe('choosing a side', () => {
  it('a team scorer is offered only their team, and records it', async () => {
    linked(football(running()), 'away');
    await start('', FOOTBALL, null);
    expect(find('Both teams')).toBeNull();
    expect(find('Record for Dynamos')).toBeNull();
    await press('Record for CAPS');
    expect(find('CAPS: Goal')).not.toBeNull();
    expect(labels().filter((l) => l.startsWith('Dynamos:'))).toEqual([]);
    expect(await chosen()).toEqual(['away']);
  });

  it('a linked team manager records too', async () => {
    const server = linked(football(running()), 'home');
    serveAs('TEAM_MANAGER');
    await start('', FOOTBALL, null);
    await press('Record for Dynamos');
    await goal();
    expect(events(server.applied)).toMatchObject([{ teamId: FOOTBALL.home.id }]);
    expect(server.state.seats).toMatchObject([{ side: 'home', kind: 'team' }]);
  });

  it('a neutral scorer has the choice before the buttons, also on the page of the live match', async () => {
    football(running());
    await start('/live', FOOTBALL, null);
    expect(find('Dynamos: Goal')).toBeNull();
    expect(text('Which team are you recording?')).toBeOnTheScreen();
    for (const name of ['Both teams', 'Dynamos', 'CAPS']) expect(find(name)).not.toBeNull();
    await press('CAPS');
    expect(find('CAPS: Goal')).not.toBeNull();
    expect(find('Dynamos: Goal')).toBeNull();
  });

  it('a neutral scorer records a whole match alone, with the choice as the only new step', async () => {
    const server = football();
    await start('', FOOTBALL, null);
    await press('Both teams');
    await press('Start the match');
    await goal();
    await goal('CAPS: Goal', /^4 Sibanda/);
    await press('End 1st half');
    await press('Yes, end it');
    await advance(200);
    await press('Start 2nd half');
    await advance(200);
    await goal();
    await press('End 2nd half');
    await press('Yes, end it');
    await advance(200);
    await press('Finish match');
    await press('Yes, finish');
    await advance(1000);
    expect(server.state).toMatchObject({
      status: 'COMPLETED',
      officialScore: { home: 2, away: 1 },
    });
    expect(taken()).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it('a match that this phone records already goes on without a question', async () => {
    const server = football(running());
    await start('', FOOTBALL, null);
    await press('Both teams');
    await goal();
    await goal('CAPS: Goal', /^4 Sibanda/);
    await (await store()).setSides('u1', FOOTBALL.id, []);
    await screen.unmount();
    await open('');
    await press('Score this match');
    expect(find('Dynamos: Goal')).not.toBeNull();
    expect(find('CAPS: Goal')).not.toBeNull();
    expect(server.state.seats).toHaveLength(2);
  });

  it('the choice of side is remembered without a connection', async () => {
    football(running());
    await start('', FOOTBALL, null);
    await cut();
    await press('CAPS');
    expect(find('CAPS: Goal')).not.toBeNull();
    await screen.unmount();
    offline();
    await open('/live');
    expect(find('CAPS: Goal')).not.toBeNull();
    expect(find('Dynamos: Goal')).toBeNull();
  });

  it('can be changed from the page of the match', async () => {
    football(running());
    await start('', FOOTBALL, ['away']);
    await press('Change team');
    await press('Dynamos');
    expect(await chosen()).toEqual(['home']);
    expect(find('Record for Dynamos')).not.toBeNull();
  });

  it('a side that another phone has is not simply chosen', async () => {
    const server = football(running());
    server.give('Farai Dube', 'home');
    await start('', FOOTBALL, null);
    await press(/^Dynamos, Farai Dube records this team on another phone/);
    expect(text('Take over from Farai Dube?')).toBeOnTheScreen();
    expect(await chosen()).toBeNull();
    expect(taken()).toEqual([]);
    await press('Yes, take over');
    expect(taken()).toEqual(['home']);
    expect(await chosen()).toEqual(['home']);
    expect(find('Dynamos: Goal')).not.toBeNull();
  });

  it('without the right to a side that another phone has, it is not offered', async () => {
    const server = linked(football(running()), 'home');
    server.phoneOf('Tendai', ['away'])([awayGoal]);
    await start('', FOOTBALL, null);
    expect(find('Record for Dynamos')).not.toBeNull();
    expect(find(/nobody here/)).toBeNull();
    expect(find(/^CAPS/)).toBeNull();
  });

  it('gets a free side at once, so that others see who records it, but takes none', async () => {
    const server = linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    // Looking at a match is not recording it.
    expect(server.state.seats).toEqual([]);
    await press('Record for Dynamos');
    await advance(100);
    expect(server.state.seats).toMatchObject([{ side: 'home', name: ME.displayName }]);
    expect(covered()).toEqual(['home']);
    expect(taken()).toEqual([]);
  });
});

it('gets its side once the server answers again, when it did not at first', async () => {
  const server = linked(football(running()), 'home');
  const normal = network.routes.get(SYNC) as never;
  network.on(SYNC, { status: 503 });
  await start('/live', FOOTBALL, null);
  expect(server.state.seats).toEqual([]);
  network.on(SYNC, normal);
  await advance(12_500);
  expect(server.state.seats).toMatchObject([{ side: 'home', kind: 'team' }]);
});

describe('covering for a team with nobody here', () => {
  it('records both, with the players of the other team', async () => {
    const server = linked(football(running()), 'home');
    server.state.lineups.away = [];
    await start('', FOOTBALL, null);
    await press('CAPS has nobody here? Record both');
    await advance(200);
    expect(server.state.seats).toMatchObject([
      { side: 'home', kind: 'team' },
      { side: 'away', kind: 'covering' },
    ]);
    await act(async () => router.navigate(`/scoring/o1/${FOOTBALL.id}/lineups`));
    await advance(100);
    await team('CAPS');
    expect(find(/^4 Sibanda.*Not in the lineup/)).not.toBeNull();
  });

  it('is the way out, not the main button', async () => {
    linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    const groundOf = (name: string) =>
      (StyleSheet.flatten(button(name).props.style) as ViewStyle).backgroundColor;
    const { brand, background } = palettes.light;
    expect(groundOf('Record for Dynamos')).toBe(brand);
    expect(groundOf('CAPS has nobody here? Record both')).toBe(background);
    await press('CAPS has nobody here? Record both');
    await screen.unmount();
    await open('');
    await press('Change team');
    // Back to their own team only: that is the main thing here.
    expect(groundOf('Record for Dynamos')).toBe(brand);
  });

  it('chosen without a connection, its entries arrive later', async () => {
    const server = linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    await cut();
    await press('CAPS has nobody here? Record both');
    await goal('CAPS: Goal', /^4 Sibanda/);
    expect(score('Dynamos 0, CAPS 1')).toBeOnTheScreen();
    await back();
    await advance(1000);
    expect(events(server.applied)).toMatchObject([{ teamId: FOOTBALL.away.id }]);
    expect(await pending()).toEqual([]);
  });

  it('also asks for a side that somebody else covers, and explains a no', async () => {
    const server = linked(football(running()), 'home');
    server.phoneOf('Rudo', [])([], { cover: ['away'] });
    await start('', FOOTBALL, null);
    await press(/^CAPS has nobody here\? Record both, Rudo records CAPS/);
    expect(text('Take over from Rudo?')).toBeOnTheScreen();
    await press('Yes, take over');
    expect(alerts().join()).toMatch(/still records CAPS/);
    expect(await chosen()).toBeNull();
  });

  it('a second user of the covering phone gets the squad when they choose the side', async () => {
    const server = linked(football(running()), 'home');
    await signedIn(null);
    const deviceId = (await boot()).scoring.deviceId;
    server.phoneOf('Rudo', ['home'], deviceId)([], { cover: ['away'] });
    server.state.lineups.away = [];
    await open('');
    await press('CAPS has nobody here? Record both');
    await advance(300);
    expect(taken()).toEqual(['away']);
    const pack = await (await store()).pack(FOOTBALL.id, 'u1');
    expect(pack?.squads.away).not.toEqual([]);
    const packs = network.sent('GET /orgs/*/scoring/fixtures/*').length;
    await advance(5 * MINUTE);
    expect(network.sent('GET /orgs/*/scoring/fixtures/*')).toHaveLength(packs);
  });

  it('gets the squad later when the first request for it fails, and asks no more then', async () => {
    const server = linked(football(running()), 'home');
    server.state.lineups.away = [];
    await start('', FOOTBALL, null);
    const squad = async () => (await (await store()).pack(FOOTBALL.id, 'u1'))?.squads.away;
    const heal = failing(PACK);
    await press('CAPS has nobody here? Record both');
    await advance(500);
    expect(server.state.seats).toHaveLength(2);
    expect(await squad()).toEqual([]);
    heal();
    await advance(12_500);
    expect(await squad()).not.toEqual([]);
    const packs = network.sent(PACK).length;
    await advance(5 * MINUTE);
    expect(network.sent(PACK)).toHaveLength(packs);
  });

  it('asks for the squad at the pace of the other questions, and not after a no', async () => {
    linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    failing(PACK);
    await press('CAPS has nobody here? Record both');
    await advance(500);
    const packs = network.sent(PACK).length;
    await advance(MINUTE);
    const more = network.sent(PACK).length - packs;
    expect(more).toBeGreaterThanOrEqual(4);
    expect(more).toBeLessThanOrEqual(6);
    failing(PACK, 403);
    await advance(12_500);
    const last = network.sent(PACK).length;
    await advance(5 * MINUTE);
    expect(network.sent(PACK)).toHaveLength(last);
  });

  it('is taken over by the team itself in the middle of the match', async () => {
    const server = linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    await press('CAPS has nobody here? Record both');
    await goal('CAPS: Goal', /^4 Sibanda/);
    await advance(100);
    await cut();
    await goal('CAPS: Goal', /^4 Sibanda/);
    server.phoneOf('Tendai', ['away'])([{ ...awayGoal, clockMs: 6 * MINUTE }]);
    await back();
    await advance(1000);
    // What was sent counts; what was not is not used, and stays until it is deleted.
    expect(score('Dynamos 0, CAPS 2')).toBeOnTheScreen();
    expect(text(/^Tendai now records CAPS on another phone\. 1 entry/)).toBeOnTheScreen();
    expect(find('Take back')).toBeNull();
    expect(button('CAPS: Goal').props.accessibilityState).toMatchObject({ disabled: true });
    // The own side goes on.
    await goal();
    expect(score('Dynamos 1, CAPS 2')).toBeOnTheScreen();
    await press('Delete them');
    expect(text(/can't be undone/)).toBeOnTheScreen();
    await press('Yes, delete');
    expect(await pending()).toEqual([]);
    expect(server.applied).toHaveLength(3);
  });

  it('a covered side is not given up while entries for it wait', async () => {
    linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    await press('CAPS has nobody here? Record both');
    await cut();
    await goal('CAPS: Goal', /^4 Sibanda/);
    await act(async () => router.back());
    await press('Change team');
    await press('Record for Dynamos');
    expect(alerts().join()).toMatch(/^Entries for CAPS.*you can delete them/);
    expect(await chosen()).toEqual(['home', 'away']);
  });
});

describe('the button to the live page, once the choice is made', () => {
  const main = /^(Record for Dynamos|Score this match)$/;
  /** Home covers for CAPS, which then joins on a phone of its own. */
  async function joined(unsent: boolean) {
    const server = linked(football(running()), 'home');
    await start('', FOOTBALL, null);
    await press('CAPS has nobody here? Record both');
    await advance(100);
    await cut();
    if (unsent) await goal('CAPS: Goal', /^4 Sibanda/);
    server.phoneOf('Tendai', ['away'])([awayGoal]);
    await back();
    await advance(1000);
    await act(async () => router.back());
    await advance(100);
    return server;
  }

  it.each([
    ['with unsent entries', true],
    ['without', false],
  ])('opens it for a covering phone whose other team arrived, %s', async (_, unsent) => {
    await joined(unsent);
    await press(main);
    expect(text(/^Take over/)).toBeNull();
    expect(button('Dynamos: Goal').props.accessibilityState).toMatchObject({ disabled: false });
    expect(text(/^Tendai now records CAPS/)).toBeOnTheScreen();
    expect(find('Delete them') !== null).toBe(unsent);
    expect(taken()).toEqual([]);
  });

  it('opens it for a neutral scorer who lost one of two sides', async () => {
    const server = football(running());
    await start('');
    server.give('Farai Dube', 'home');
    await advance(13_000);
    await press(main);
    expect(text(/^Take over/)).toBeNull();
    expect(button('CAPS: Goal').props.accessibilityState).toMatchObject({ disabled: false });
    expect(find('Take back')).not.toBeNull();
    expect(taken()).toEqual([]);
  });

  it('entries that can no longer be sent do not keep somebody at a side', async () => {
    await joined(true);
    // Started again without a signal, the app knows the choice and who records CAPS now.
    await screen.unmount();
    offline();
    await open('');
    await press('Change team');
    await press('Record for Dynamos');
    expect(await chosen()).toEqual(['home']);
    expect(await pending()).toHaveLength(1);
    expect(find('Delete them')).not.toBeNull();
  });
});

describe('recording one side', () => {
  const away = async (state = running()) => {
    const server = linked(football(state), 'away');
    const home = server.phoneOf('Farai Dube', ['home']);
    home([clock()], { take: ['home'] });
    Object.assign(server.state, state);
    await start('/live', FOOTBALL, null);
    return { server, home };
  };

  it('the away phone never offers home actions, two buttons to a row', async () => {
    const window = { width: 390, height: 844, scale: 2, fontScale: 1 };
    const size = jest.spyOn(Dimensions, 'get').mockReturnValue(window);
    await away();
    const actions = labels().filter((l) => /^(Dynamos|CAPS): /.test(l));
    expect(actions.length).toBeGreaterThan(3);
    expect(actions.filter((l) => l.startsWith('Dynamos'))).toEqual([]);
    const rows = screen.getAllByTestId('actions');
    expect(rows[0]?.children).toHaveLength(2);
    size.mockRestore();
  });

  it('undo removes only an own entry, and the timeline edits only those', async () => {
    const { server, home } = await away();
    await goal('CAPS: Goal', /^4 Sibanda/);
    home([homeGoal]);
    await advance(13_000);
    expect(score('Dynamos 1, CAPS 1')).toBeOnTheScreen();
    expect(find(/^Edit: Goal, 9 Banda/)).toBeNull();
    expect(find(/^Edit: Goal, 4 Sibanda/)).not.toBeNull();
    await press(/^Undo: Goal, 4 Sibanda/);
    expect(find(/^Undo/)).toBeNull();
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    await advance(1000);
    expect(server.state.events.filter((e) => e.voided)).toMatchObject([{ playerId: 'a4' }]);
  });

  it("another phone's goal is read out with the score, once, and an own one is not", async () => {
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { home } = await away();
    say.mockClear();
    home([homeGoal]);
    await advance(13_000);
    expect(say.mock.calls).toEqual([["Dynamos: Goal, 9 Banda, 6'. Dynamos 1, CAPS 0"]]);
    await goal('CAPS: Goal', /^4 Sibanda/);
    await advance(30_000);
    expect(say.mock.calls.slice(1)).toEqual([['Dynamos 1, CAPS 1']]);
    say.mockRestore();
  });

  it('says who is on the other phone, or that nobody is yet', async () => {
    const server = linked(football(running()), 'home');
    await start('/live', FOOTBALL, null);
    expect(text(/^CAPS has not joined yet/)).toBeOnTheScreen();
    server.phoneOf('Tendai', ['away'])([awayGoal]);
    await advance(13_000);
    expect(text(/^CAPS: Tendai · checked/)).toBeOnTheScreen();
    await cut();
    await advance(3 * MINUTE);
    expect(text(/^CAPS: Tendai · checked [23] min ago$/)).toBeOnTheScreen();
  });

  it('shows the lineup of the other team without changing it', async () => {
    await away();
    await act(async () => router.navigate(`/scoring/o1/${FOOTBALL.id}/lineups`));
    await advance(100);
    expect(find(/^4 Sibanda/)).not.toBeNull();
    await team('Dynamos');
    expect(text('9 Banda')).toBeOnTheScreen();
    expect(find(/9 Banda/)).toBeNull();
    expect(text(/^Only Dynamos can change/)).toBeOnTheScreen();
  });
});

describe('the clock', () => {
  it('is on the home phone, and the away phone can take it after a question', async () => {
    const server = linked(football(), 'away');
    const home = server.phoneOf('Farai Dube', ['home']);
    home([clock()], { take: ['home'] });
    await start('/live', FOOTBALL, null);
    for (const name of ['Pause', 'End 1st half', 'Finish match', 'Set clock']) {
      expect(find(name)).toBeNull();
    }
    await advance(MINUTE);
    expect(clockText()).toBe('01:00');
    await press('Run the clock here');
    expect(text(/^Farai Dube runs the clock on another phone/)).toBeOnTheScreen();
    expect(taken()).toEqual([]);
    await press('Yes, run it here');
    expect(taken()).toEqual(['clock']);
    expect(find('Pause')).not.toBeNull();
    expect(server.state.seats).toHaveLength(2);
  });

  it('nobody has it: the home phone has the buttons, the away phone asks', async () => {
    linked(football(), 'home');
    await start('/live', FOOTBALL, null);
    expect(find('Start the match')).not.toBeNull();
    await screen.unmount();
    const { openMatches } = await boot();
    expect(openMatches.isOpen('u1', FOOTBALL.id)).toBe(false);
    linked(football(), 'away');
    await (await store()).setSides('u1', FOOTBALL.id, ['away']);
    await open();
    expect(find('Start the match')).toBeNull();
    await press('Run the clock here');
    expect(text(/^Nobody runs the clock yet\. Dynamos usually does/)).toBeOnTheScreen();
  });

  it('nobody has it: "Yes" takes nothing, and the first use of the clock gets it', async () => {
    const server = linked(football(), 'away');
    await start('/live', FOOTBALL, null);
    await press('Run the clock here');
    await press('Yes, run it here');
    expect(find('Start the match')).not.toBeNull();
    expect(taken()).toEqual([]);
    expect(server.state.clockPhone).toBeNull();
    await press('Start the match');
    await advance(500);
    expect(taken()).toEqual([]);
    expect(server.state).toMatchObject({ status: 'LIVE', clockPhone: { name: ME.displayName } });
  });

  it('wanted here and started at the same moment on the home phone, it is theirs', async () => {
    const server = linked(football(), 'away');
    await start('/live', FOOTBALL, null);
    await press('Run the clock here');
    await press('Yes, run it here');
    server.phoneOf('Farai Dube', ['home'])([clock()]);
    await press('Start the match');
    await advance(500);
    expect(server.state.clockPhone).toMatchObject({ name: 'Farai Dube' });
    expect(clocks(server.applied)).toHaveLength(1);
    expect(await pending()).toEqual([]);
    expect(text(/^Farai Dube runs the clock.*doesn't count/)).toBeOnTheScreen();
    expect(find('Pause')).toBeNull();
  });

  it('somebody else got it while the question was open: asks again with the name', async () => {
    const server = linked(football(), 'away');
    await start('/live', FOOTBALL, null);
    await press('Run the clock here');
    server.phoneOf('Farai Dube', ['home'])([clock()]);
    await advance(13_000);
    expect(text(/^Nobody runs the clock yet/)).toBeOnTheScreen();
    await press('Yes, run it here');
    expect(taken()).toEqual([]);
    expect(text(/^Farai Dube runs the clock/)).toBeOnTheScreen();
    expect(alerts().join()).toMatch(/^This has changed/);
    server.phoneOf('Tendai', ['home'], 'third')([], { take: ['clock'] });
    await advance(13_000);
    await press('Yes, run it here');
    expect(taken()).toEqual([]);
    expect(text(/^Tendai runs the clock/)).toBeOnTheScreen();
    await press('Yes, run it here');
    expect(taken()).toEqual(['clock']);
    expect(find('Pause')).not.toBeNull();
  });

  it('only wanted, it is not kept when the live page is left', async () => {
    linked(football(), 'away');
    await start('', FOOTBALL, null);
    await press('Record for CAPS');
    await press('Run the clock here');
    await press('Yes, run it here');
    expect(find('Start the match')).not.toBeNull();
    await act(async () => router.back());
    await advance(100);
    await press('Record for CAPS');
    expect(find('Start the match')).toBeNull();
    expect(find('Run the clock here')).not.toBeNull();
  });

  it('wanted by one user of the phone, it is not there for the next', async () => {
    const server = linked(football(), 'away');
    await start('/live', FOOTBALL, null);
    await press('Run the clock here');
    await press('Yes, run it here');
    await cut();
    await press('Start the match');
    await screen.unmount();
    const { session } = await boot();
    await session.end();
    await back();
    const user = { ...ME, id: 'u2', displayName: 'Farai Dube' };
    network.on('POST /auth/login', () => ({ status: 200, body: { user, ...pair('refresh-9') } }));
    network.on('GET /me', { status: 200, body: user });
    await session.signIn('farai@example.com', 'correct horse');
    await open('/live');
    expect(find('Run the clock here')).not.toBeNull();
    expect(find('Pause')).toBeNull();
    await press('Run the clock here');
    await press('Yes, run it here');
    expect(find('Pause')).not.toBeNull();
    await press('Pause');
    await advance(500);
    // Each sends only what they did themselves.
    expect(clocks(server.applied)).toMatchObject([{ running: false }]);
    expect(clocks(await (await store()).pending(FOOTBALL.id, 'u1'))).toHaveLength(1);
    expect(taken()).toEqual([]);
  });

  it('nobody has it and there is no connection: the buttons come at once', async () => {
    const server = linked(football(), 'away');
    await start('/live', FOOTBALL, null);
    await cut();
    await press('Run the clock here');
    await press('Yes, run it here');
    await press('Start the match');
    expect(clocks(await pending())).toHaveLength(1);
    await back();
    await advance(1000);
    expect(server.state).toMatchObject({ status: 'LIVE', clockPhone: { name: ME.displayName } });
  });

  it('home loses the connection, away takes the clock, and home hears of it once', async () => {
    const server = linked(football(running(40)), 'home');
    await start('/live', FOOTBALL, null);
    await press('Pause');
    await press('Continue');
    await advance(100);
    const before = server.applied.length;
    const away = server.phoneOf('Tendai', ['away']);
    await cut();
    await goal();
    away([], { take: ['clock'] });
    away([clock({ running: false, periodEnded: true, elapsedMs: 46 * MINUTE })]);
    await press('End 1st half');
    await press('Yes, end it');
    await back();
    await advance(2000);
    // The goal counts, with its minute; the clock is the one of the away phone.
    expect(events(server.applied)).toMatchObject([{ teamId: FOOTBALL.home.id }]);
    expect(server.applied.length).toBe(before + 2);
    expect(server.state.elapsedMs).toBe(46 * MINUTE);
    expect(await pending()).toEqual([]);
    expect(text(/^Tendai runs the clock.*doesn't count/)).toBeOnTheScreen();
    expect(find('Start 2nd half')).toBeNull();
    await press('OK');
    expect(text(/^Tendai runs the clock/)).toBeNull();
    await press('Run the clock here');
    await press('Yes, run it here');
    expect(find('Start 2nd half')).not.toBeNull();
  });

  it('without news for a minute a phone goes on alone, and logs nothing about it', async () => {
    const server = linked(football(), 'away');
    const home = server.phoneOf('Farai Dube', ['home']);
    home([clock()], { take: ['home'] });
    await start('/live', FOOTBALL, null);
    await press('Run the clock here');
    expect(find(/on this phone only/)).toBeNull();
    await press('Cancel');
    await cut();
    await advance(60 * MINUTE);
    await press('Run the clock here');
    await press('Start 2nd half on this phone only');
    expect(clocks(await pending())).toEqual([]);
    await advance(3 * MINUTE);
    expect(clockText()).toBe('48:00');
    await goal('CAPS: Goal', /^4 Sibanda/);
    expect(events(await pending())).toMatchObject([{ period: 2 }]);
    await press('Run the clock here');
    await press('End 2nd half on this phone only');
    // The match has come as far meanwhile: its clock counts, and the goal keeps its minute.
    home([clock({ period: 2, elapsedMs: 10 * MINUTE })]);
    await back();
    await advance(1000);
    expect(clockText()).toMatch(/^55:0/);
    expect(await (await store()).localClock(FOOTBALL.id)).toBeNull();
    const [sent] = events(server.applied);
    expect(sent?.period).toBe(2);
    expect(sent?.clockMs).toBeLessThan(49 * MINUTE);
  });

  it('taking it goes on from the clock of this phone', async () => {
    const server = linked(football(), 'away');
    const home = server.phoneOf('Farai Dube', ['home']);
    home([clock()], { take: ['home'] });
    await start('/live', FOOTBALL, null);
    await cut();
    await advance(60 * MINUTE);
    await press('Run the clock here');
    await press('Start 2nd half on this phone only');
    await advance(2 * MINUTE);
    await back();
    await advance(1000);
    await press('Run the clock here');
    await press('Yes, run it here');
    await advance(500);
    expect(server.state).toMatchObject({ period: 2, clockPhone: { name: ME.displayName } });
    expect(clockText()).toMatch(/^47:0/);
  });

  it('taking it does not put an old clock of this phone over a newer one of the match', async () => {
    const server = linked(football(), 'away');
    const home = server.phoneOf('Farai Dube', ['home']);
    home([clock()], { take: ['home'] });
    await start('/live', FOOTBALL, null);
    await cut();
    await advance(60 * MINUTE);
    home([clock({ period: 2 })]);
    await advance(5 * MINUTE);
    await press('Run the clock here');
    await press('Start 2nd half on this phone only');
    await press('Run the clock here');
    // The signal is back, and the phone has not heard the match yet.
    network.down = false;
    const before = clocks(server.applied).length;
    await press('Yes, run it here');
    await advance(500);
    expect(taken()).toEqual(['clock']);
    expect(clocks(server.applied)).toHaveLength(before);
    expect(clockText()).toMatch(/^50:0/);
    expect(await (await store()).localClock(FOOTBALL.id)).toBeNull();
  });

  it('nobody has it: a later clock of this phone goes along, without taking anything', async () => {
    const server = linked(football(running(40)), 'away');
    await start('/live', FOOTBALL, null);
    await cut();
    await advance(20 * MINUTE);
    await press('Run the clock here');
    await press('Start 2nd half on this phone only');
    await advance(2 * MINUTE);
    await press('Run the clock here');
    network.down = false;
    await press('Yes, run it here');
    await back();
    await advance(1000);
    expect(taken()).toEqual([]);
    expect(server.state).toMatchObject({ period: 2, clockPhone: { name: ME.displayName } });
    expect(clockText()).toMatch(/^47:0/);
  });

  it('a correction after the end brings no finish while another phone has the clock', async () => {
    const server = linked(football({ ...ended(2, 46) }), 'home');
    server.apply({ ...homeGoal, opId: 'g1', at: 0 });
    Object.assign(server.state, { status: 'COMPLETED', resultSource: 'EVENTS' });
    server.state.officialScore = { home: 1, away: 0 };
    server.state.clockPhone = { deviceId: 'other', name: 'Tendai' };
    server.applied.length = 0;
    await start('/live', FOOTBALL, null);
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    await advance(500);
    expect(server.applied.map((op) => op.kind)).toEqual(['void']);
  });
});

describe('when something is taken or removed', () => {
  it('a side that was taken is taken back, and its unsent entries count again', async () => {
    const server = football(running());
    await start();
    await cut();
    await goal();
    server.give('Farai Dube', 'home');
    await back();
    await advance(1000);
    expect(score('Dynamos 0, CAPS 0')).toBeOnTheScreen();
    expect(text(/^Farai Dube now records Dynamos on another phone\. 1 entry/)).toBeOnTheScreen();
    await press('Take back');
    expect(text('Take over from Farai Dube?')).toBeOnTheScreen();
    await press('Yes, take over');
    await advance(500);
    expect(taken()).toEqual(['home']);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(events(server.applied)).toHaveLength(1);
    expect(text(/now records Dynamos/)).toBeNull();
  });

  it('"Take over" names everybody whose part it takes', async () => {
    const server = football(running());
    server.give('Farai Dube', 'home', 'clock');
    server.give('Tendai', 'away');
    await start('', FOOTBALL, null);
    await press(/^Both teams/);
    expect(text('Take over from Farai Dube, Tendai?')).toBeOnTheScreen();
    expect(text(/^Dynamos: Farai Dube CAPS: Tendai The clock: Farai Dube /)).toBeOnTheScreen();
    await press('Yes, take over');
    expect(taken()).toEqual(['home', 'away', 'clock']);
  });

  it('a side that somebody else got while the question was open is asked for again', async () => {
    const server = football(running());
    server.give('Farai Dube', 'home');
    await start('', FOOTBALL, null);
    await press(/^Dynamos, Farai Dube/);
    server.phoneOf('Tendai', ['home'], 'third')([], { take: ['home'] });
    await advance(13_000);
    expect(text('Take over from Farai Dube?')).toBeOnTheScreen();
    await press('Yes, take over');
    expect(taken()).toEqual([]);
    expect(text('Take over from Tendai?')).toBeOnTheScreen();
    expect(alerts().join()).toMatch(/^This has changed/);
    await press('Yes, take over');
    expect(taken()).toEqual(['home']);
    expect(await chosen()).toEqual(['home']);
  });

  it('no answer to "Take back" is not a no, when something before it was answered', async () => {
    const server = football(running());
    await start();
    server.give('Farai Dube', 'home');
    await advance(13_000);
    const normal = network.routes.get(SYNC) as (request: unknown) => never;
    let answer = () => {};
    network.on(SYNC, (request) => {
      network.on(SYNC, { status: 503 });
      return new Promise((resolve) => {
        answer = () => resolve(normal(request));
      });
    });
    await goal('CAPS: Goal', /^4 Sibanda/);
    await press('Take back');
    await press('Yes, take over');
    await act(async () => answer());
    await advance(500);
    expect(taken()).toEqual(['home']);
    expect(events(server.applied)).toHaveLength(1);
    expect(alerts().join()).toMatch(/That did not work\. Check the signal/);
  });

  it('what is still theirs is fetched later when the first request for it fails', async () => {
    const server = linked(football(running()), 'home', 'away');
    await start('/live', FOOTBALL, ['home', 'away']);
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    server.state.seats = server.state.seats.filter((s) => s.side === 'home');
    const heal = failing(PACK);
    await goal('CAPS: Goal', /^4 Sibanda/);
    const mySides = async () => (await (await store()).pack(FOOTBALL.id, 'u1'))?.mySides;
    expect(await mySides()).toEqual(['home', 'away']);
    heal();
    await advance(12_500);
    expect(await mySides()).toEqual(['home']);
  });

  it('entries of a removed team link stay, do not count, and can be deleted', async () => {
    const server = linked(football(running()), 'home', 'away');
    await start('/live', FOOTBALL, ['home', 'away']);
    await cut();
    await goal('CAPS: Goal', /^4 Sibanda/);
    await goal();
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    server.state.seats = server.state.seats.filter((s) => s.side === 'home');
    server.state.revision += 1;
    await back();
    await advance(1000);
    expect(events(server.applied)).toMatchObject([{ teamId: FOOTBALL.home.id }]);
    expect(server.state.seats).toMatchObject([{ side: 'home' }]);
    expect(await pending()).toHaveLength(1);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(text(/^You can no longer record CAPS\. 1 entry.*Ask an admin/)).toBeOnTheScreen();
    await advance(5 * MINUTE);
    expect(await pending()).toHaveLength(1);
    await press('Delete them');
    await press('Yes, delete');
    expect(await pending()).toEqual([]);
  });

  it('so do those of somebody who may not record the match at all any more', async () => {
    linked(football(running()), 'home');
    await start('/live', FOOTBALL, null);
    await cut();
    await goal();
    await press('Pause');
    for (const route of [SYNC, STATE, 'GET /orgs/*/scoring/fixtures/*']) {
      network.on(route, { status: 403, body: { message: 'orgs.forbidden' } });
    }
    await back();
    await advance(1000);
    expect(await pending()).toHaveLength(2);
    expect(text(/^You can no longer record this match\. 2 entries/)).toBeOnTheScreen();
    expect(button('Dynamos: Goal').props.accessibilityState).toMatchObject({ disabled: true });
    await press('Delete them');
    await press('Yes, delete');
    expect(await pending()).toEqual([]);
  });
});

it('a clock change that was dropped after the match was closed is told when it opens again', async () => {
  const server = linked(football(running(40)), 'home');
  await start('/live', FOOTBALL, null);
  await press('Pause');
  await advance(100);
  await cut();
  await press('Continue');
  await act(async () => router.dismissTo('/'));
  server.phoneOf('Tendai', ['away'])([], { take: ['clock'] });
  await back();
  await advance(20_000);
  expect(await pending()).toEqual([]);
  await act(async () => router.navigate(`/scoring/o1/${FOOTBALL.id}/live`));
  await advance(200);
  expect(text(/^Tendai runs the clock.*doesn't count/)).toBeOnTheScreen();
});
