import { router } from 'expo-router';
import { act, screen } from 'expo-router/testing-library';
import { DeviceEventEmitter, Dimensions, StyleSheet, type ViewStyle } from 'react-native';
import { boot } from '@/boot';
import { appState, network, type FakeRequest } from './fakes';
import {
  advance,
  button,
  ended,
  FOOTBALL,
  football,
  goal,
  MINUTE,
  NOW,
  press,
  running,
  score,
  signedIn,
  start,
  SYNC,
} from './play';
import { serve, STATE } from './server';

/** What the other phone does arrives by itself: how often it is asked for, and what it moves. */

let random: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL] });
  random = jest.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => random.mockRestore());

const PACK = 'GET /orgs/*/scoring/fixtures/*';
const asked = () => network.sent(STATE).length;
const status = (next: 'background' | 'active') => act(async () => appState.change(next));
const homeGoal = {
  kind: 'event' as const,
  type: 'goal',
  teamId: FOOTBALL.home.id,
  playerId: 'h9',
  period: 1,
  clockMs: 5 * MINUTE,
};

describe('asking for the state', () => {
  it('happens every 10 seconds, and every 30 after two minutes without a change', async () => {
    const server = football(running());
    await start();
    await advance(60_000);
    expect(asked()).toBe(6);
    await advance(60_000);
    const before = asked();
    await advance(5 * MINUTE);
    expect(asked() - before).toBeLessThanOrEqual(11);
    expect(asked() - before).toBeGreaterThanOrEqual(9);
    server.phoneOf('Farai', ['home'])([homeGoal], { take: ['home'] });
    await advance(30_000);
    const later = asked();
    await advance(60_000);
    expect(asked() - later).toBe(6);
  });

  it('is as quick after the end while two teams are still to agree, and then calm', async () => {
    const server = football(ended(2, 90));
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    const caps = server.phoneOf('Tendai', ['away']);
    caps([{ kind: 'finish' }, { kind: 'done', side: 'away' }]);
    const { deviceId } = (await boot()).scoring;
    server.phoneOf('Rudo', ['home'], deviceId)([{ kind: 'done', side: 'home' }]);
    await start('/report', FOOTBALL, ['home']);
    expect(server.answer().state.verification).toBe('provisional');
    await advance(60_000);
    expect(asked()).toBe(6);
    // The two minutes without a change count here too.
    await advance(60_000);
    const before = asked();
    await advance(MINUTE);
    expect(asked() - before).toBeLessThanOrEqual(3);
    server.signFor('home', 'Farai', 'u3');
    server.signFor('away');
    server.state.revision += 1;
    await advance(30_000);
    const confirmed = asked();
    await advance(MINUTE);
    expect(asked() - confirmed).toBe(2);
  });

  it('is not done by all phones in the same moment', async () => {
    random.mockReturnValue(0.99);
    football(running());
    await start();
    await advance(11_000);
    expect(asked()).toBe(0);
    await advance(1100);
    expect(asked()).toBe(1);
  });

  // Of the other team the server gives only the players whom the match names. When this phone
  // fetched the match there were none: that team chose its lineup later.
  it('fetches the names of players whom the other team brought into the match', async () => {
    const server = football(running());
    const { squads } = server.pack;
    const theirs = squads.away;
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    squads.away = [];
    server.state.lineups.away = [];
    await start('/live', FOOTBALL, ['home']);
    const packs = () => network.sent(PACK).length;
    const before = packs();

    squads.away = theirs;
    const entries = theirs.map(({ playerId, shirtNumber, position }) => ({
      ...{ playerId, shirtNumber, position },
      starter: true,
    }));
    const goalOf = { ...homeGoal, teamId: FOOTBALL.away.id, playerId: 'a4' };
    const lineup = { kind: 'lineup' as const, teamId: FOOTBALL.away.id, entries };
    server.phoneOf('Tendai', ['away'])([lineup, goalOf]);
    await advance(13_000);
    expect(button(/^Disagree: Goal, 4 \w+/)).toBeOnTheScreen();
    expect(packs() - before).toBe(1);
  });

  it('does not ask again and again for a name that the server does not give', async () => {
    const server = football(running());
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    await start('/live', FOOTBALL, ['home']);
    const before = network.sent(PACK).length;
    const goalOf = { ...homeGoal, teamId: FOOTBALL.away.id, playerId: 'nobody' };
    server.phoneOf('Tendai', ['away'])([goalOf]);
    await advance(MINUTE);
    expect(button(/^Disagree: Goal, Player without a name/)).toBeOnTheScreen();
    expect(network.sent(PACK).length - before).toBe(1);
  });

  it('names the revision that the phone has, and keeps the newer state', async () => {
    const server = football(running());
    await start();
    server.phoneOf('Farai', ['home'])([homeGoal], { take: ['home'] });
    const { revision } = server.state;
    await advance(21_000);
    const [first, second] = network.sent(STATE);
    expect(first?.path).toMatch(/revision=\d+$/);
    expect(second?.path).toContain(`revision=${revision}`);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
  });

  it('stops in the background and when the page closes', async () => {
    football(running());
    await start('');
    await status('background');
    await advance(MINUTE);
    expect(asked()).toBe(0);
    await status('active');
    await advance(11_000);
    expect(asked()).toBe(1);
    await act(async () => router.dismissTo('/settings'));
    await advance(5 * MINUTE);
    expect(asked()).toBe(1);
  });

  it('stops without a connection', async () => {
    football(running());
    await start();
    await act(async () => network.change({ isConnected: false }));
    await advance(MINUTE);
    expect(asked()).toBe(0);
    await act(async () => network.change({ isConnected: true }));
    await advance(11_000);
    expect(asked()).toBe(1);
  });

  it('has one timer, however many pages of the match are open', async () => {
    football(running());
    await start('');
    await press('Score this match');
    await advance(30_500);
    expect(asked()).toBe(3);
  });

  it('is slow for a match that is over', async () => {
    football({ ...ended(2, 46), status: 'COMPLETED', resultSource: 'EVENTS' });
    await start('/report');
    await advance(61_000);
    expect(asked()).toBe(2);
  });

  it('waits after too many requests, and for the end of a send', async () => {
    football(running());
    await start();
    network.on(STATE, { status: 429 });
    await advance(10_500);
    expect(asked()).toBe(1);
    await advance(55_000);
    expect(asked()).toBe(1);
    await advance(10_000);
    expect(asked()).toBe(2);
  });

  it('is not done while something is being sent', async () => {
    football(running());
    await start();
    const normal = network.routes.get(SYNC) as (r: FakeRequest) => never;
    network.on(SYNC, async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 14_000));
      return normal(request);
    });
    await goal();
    await advance(13_000);
    expect(asked()).toBe(0);
    await advance(12_000);
    expect(asked()).toBe(1);
  });

  it('does nothing any more when the page closes while a question is under way', async () => {
    const server = football(running());
    await signedIn();
    const { openMatches } = await boot();
    const match = openMatches.get('u1', 'o1', FOOTBALL.id);
    const close = match.subscribe(() => {});
    await advance(100);
    const normal = network.routes.get(STATE) as (r: FakeRequest) => never;
    network.on(STATE, async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return normal(request);
    });
    await advance(10_100);
    expect(asked()).toBe(1);
    server.phoneOf('Farai', ['home'])([homeGoal]);
    close();
    const seen = match.state();
    await advance(5 * MINUTE);
    expect(match.state()).toBe(seen);
    expect(asked()).toBe(1);
  });
});

type Node = ReturnType<typeof button>;
const flat = (node: Node) => (StyleSheet.flatten(node.props.style as ViewStyle) ?? {}) as ViewStyle;
/** All that is above the actions on the page that scrolls, as far as it takes room. */
function above(): string {
  const draw = (part: Node | string): unknown => {
    if (typeof part === 'string') return part;
    const { numberOfLines } = part.props as { numberOfLines?: number };
    const { height, minHeight, ...style } = flat(part);
    delete style.opacity;
    if (height !== undefined) return { height };
    const inside = numberOfLines === undefined && minHeight === undefined;
    return {
      type: part.type,
      style: { ...style, minHeight },
      children: inside ? part.children.map((c) => draw(c as Node)) : [],
    };
  };
  const levels: unknown[] = [];
  let at: Node = screen.getByTestId('teams');
  while (at.type !== 'RCTScrollView' && at.parent) {
    const all = at.parent.children as Node[];
    levels.push(all.slice(0, all.indexOf(at)).map(draw));
    at = at.parent;
  }
  return JSON.stringify(levels, null, 1);
}

describe.each([1, 2])('on the live page, with text %i times its size', (fontScale) => {
  let size: jest.SpyInstance;
  beforeEach(() => {
    const window = { width: 390, height: 844, scale: 2, fontScale };
    size = jest.spyOn(Dimensions, 'get').mockReturnValue(window);
    DeviceEventEmitter.emit('didUpdateDimensions', { window, screen: window });
  });
  afterEach(() => size.mockRestore());

  const names = () =>
    screen
      .getAllByRole('button')
      .map((b) => String(b.props.accessibilityLabel))
      .filter((name) => /^(CAPS|Dynamos): /.test(name));

  it("another phone's goal, joining and kick-off move no button", async () => {
    const server = football();
    Object.assign(server.pack, { mySides: ['away'], teamSides: ['away'] });
    await start('/live', FOOTBALL, ['away']);
    const before = above();
    const buttons = names();
    const home = server.phoneOf('Farai Dube with a very long name indeed', ['home']);
    home([], { take: ['home'] });
    await advance(10_500);
    expect(above()).toBe(before);
    home([{ kind: 'clock', period: 1, running: true, periodEnded: false, elapsedMs: 0 }, homeGoal]);
    await advance(10_500);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(button('CAPS: Goal').props.accessibilityState).toMatchObject({ disabled: false });
    expect(above()).toBe(before);
    expect(names()).toEqual(buttons);
  });

  it('a clock and a side that another phone takes leave the buttons where they are', async () => {
    const server = football(running());
    await start();
    const buttons = names();
    const zone = () => screen.getByTestId('clockZone');
    await act(async () =>
      zone().props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 160 } } }),
    );
    server.give('Farai Dube', 'home', 'clock');
    await advance(10_500);
    expect(button('Run the clock here')).toBeOnTheScreen();
    expect(flat(zone()).minHeight).toBe(160);
    expect(names()).toEqual(buttons);
    expect(button('Dynamos: Goal').props.accessibilityState).toMatchObject({ disabled: true });
    expect(button('CAPS: Goal').props.accessibilityState).toMatchObject({ disabled: false });
  });

  it('the end of the match by another phone moves nothing either', async () => {
    const server = football(running());
    Object.assign(server.pack, { mySides: ['away'], teamSides: ['away'] });
    const home = server.phoneOf('Farai Dube', ['home']);
    home([], { take: ['home', 'clock'] });
    await start('/live', FOOTBALL, ['away']);
    await goal('CAPS: Goal', /^4 Sibanda/);
    await act(async () =>
      screen.getByTestId('clockZone').props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 48 } },
      }),
    );
    home([{ kind: 'finish' }]);
    await advance(10_500);
    expect(screen.getByText(/^This match is finished/)).toBeOnTheScreen();
    expect(flat(screen.getByTestId('clockZone')).minHeight).toBe(48);
    // Undo keeps its place, but the match is corrected in its timeline now.
    expect(button(/^Undo/).props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('clockZone').children).toHaveLength(0);
  });

  const cut = (down: boolean) =>
    act(async () => {
      network.down = down;
      network.change({ isConnected: !down, isInternetReachable: !down });
    });

  it('a covered side that its team takes over moves nothing', async () => {
    const server = football(running());
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    await start('/live', FOOTBALL, ['home', 'away']);
    await cut(true);
    await goal('CAPS: Goal', /^4 Sibanda/);
    const [before, buttons] = [above(), names()];
    server.phoneOf('Tendai', ['away'])([], { take: ['away'] });
    await cut(false);
    await advance(1000);
    expect(button('CAPS: Goal').props.accessibilityState).toMatchObject({ disabled: true });
    expect(above()).toBe(before);
    expect(names()).toEqual(buttons);
  });

  it('one of two team links that is removed moves nothing', async () => {
    const server = football(running());
    Object.assign(server.pack, { teamSides: ['home', 'away'] });
    await start();
    await goal('CAPS: Goal', /^4 Sibanda/);
    const [before, buttons] = [above(), names()];
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    server.state.seats = server.state.seats.filter((s) => s.side === 'home');
    await goal('CAPS: Goal', /^4 Sibanda/);
    await advance(1000);
    expect(button('CAPS: Goal').props.accessibilityState).toMatchObject({ disabled: true });
    expect(above()).toBe(before);
    expect(names()).toEqual(buttons);
  });

  it('access that is removed altogether moves nothing', async () => {
    const server = football(running());
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    await start('/live', FOOTBALL, null);
    const zone = () => screen.getByTestId('clockZone');
    await act(async () =>
      zone().props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 160 } } }),
    );
    const buttons = names();
    const line = () => flat(screen.getByTestId('otherPhone')).height;
    const height = line();
    network.on(STATE, { status: 403, body: { message: 'orgs.forbidden' } });
    await advance(10_500);
    expect(button('Dynamos: Goal').props.accessibilityState).toMatchObject({ disabled: true });
    expect(line()).toBe(height);
    expect(flat(zone()).minHeight).toBe(160);
    expect(names()).toEqual(buttons);
  });
});
