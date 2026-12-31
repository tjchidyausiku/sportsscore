import type { RefereeSignInput, ScoringPack, SideKey } from '@ss/sdk';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { boot } from '@/boot';
import { network } from './fakes';
import {
  advance,
  button,
  ended,
  FOOTBALL,
  football,
  MINUTE,
  NOW,
  offline,
  open,
  pending,
  press,
  start,
  twice,
} from './play';
import { ME, REFEREE_SIGN, serve, STATE } from './server';

/** The referee signs a match on the phone of a team, and who that was is shown on every phone. */

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL] });
});

const find = (name: string | RegExp) => screen.queryByRole('button', { name });
const text = (what: string | RegExp) => screen.queryByText(what);
const news = () => advance(35_000);
const sent = () => network.sent(REFEREE_SIGN).map(({ body }) => body as RefereeSignInput);
const isDisabled = (name: string) => button(name).props.accessibilityState.disabled as boolean;
const type = (label: string, value: string) =>
  fireEvent.changeText(screen.getByLabelText(label), value);
const choose = (name: RegExp) => fireEvent.press(screen.getByRole('radio', { name }));
const field = () => screen.getByLabelText('Name of the referee');
const texts = () => screen.getAllByText(/./).map((e) => [e.props.children].flat().join(''));
function expectOrder(...all: string[]): void {
  const at = all.map((one) => texts().indexOf(one));
  expect(all.filter((_, i) => at[i] === -1)).toEqual([]);
  expect(at).toEqual([...at].sort((x, y) => x - y));
}

const SIGN_HOME = 'Sign for Dynamos';
const FIRST = 'The referee signs first';
const HERE = 'The referee is here to sign';
const SIGN = 'Sign as referee';
const YES = 'Yes, sign';
const MOYO: ScoringPack['officials'] = [
  { role: 'REFEREE', name: 'T. Moyo' },
  { role: 'ASSISTANT_1', name: 'S. Dube' },
];
const GOAL = {
  ...{ kind: 'event' as const, type: 'goal', teamId: FOOTBALL.home.id, playerId: 'h9' },
  ...{ period: 1, clockMs: 11 * MINUTE },
};
const DONE = (side: SideKey) => ({ kind: 'done' as const, side });

/** Dynamos 1, CAPS 0, recorded by two teams that have entered everything. This is Dynamos' phone. */
async function match({ must = true, done = true, officials = MOYO } = {}) {
  const server = football(ended(2, 90));
  Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'], officials });
  server.state.refereeMustSign = must;
  const { deviceId } = (await boot()).scoring;
  const theirs = server.phoneOf('Tendai', ['away']);
  server.phoneOf(ME.displayName, ['home'], deviceId)([GOAL, ...(done ? [DONE('home')] : [])]);
  theirs([DONE('away'), { kind: 'finish' }]);
  server.applied.length = 0;
  return { server, theirs };
}
const review = () => start('/sign-off', FOOTBALL, ['home']);
type Server = Awaited<ReturnType<typeof match>>['server'];
const signers = ({ state }: Server) => state.signOffs.map(({ role }) => role);

describe('the referee on the review page', () => {
  it('comes before the teams, with the appointed name filled in', async () => {
    const { server } = await match();
    await review();
    expectOrder('Officials', 'Referee: T. Moyo', 'Assistant referee 1: S. Dube', FIRST, SIGN_HOME);
    expect(field().props.value).toBe('T. Moyo');
    expect(text(/^Hand the phone to the referee/)).toBeOnTheScreen();
    expect(isDisabled(SIGN_HOME)).toBe(true);
    expect(text('The referee must sign first. After that, the teams can sign.')).toBeOnTheScreen();

    const { recordHash } = server.state;
    await press(SIGN);
    expect(text('T. Moyo confirms this result: 1 – 0')).toBeOnTheScreen();
    expect(sent()).toEqual([]);
    await twice(YES);
    expect(sent()).toEqual([{ name: 'T. Moyo', recordHash }]);
    expect(text(FIRST)).toBeNull();
    expectOrder('Signatures', "Referee: T. Moyo, typed on Dynamos' phone", SIGN_HOME);
    expect(text(/was appointed/)).toBeNull();
    await press(SIGN_HOME);
    await press(YES);
    expect(signers(server)).toEqual(['REFEREE', 'HOME_TEAM']);
  });

  it('may be somebody else, and the page says who was appointed', async () => {
    const { server } = await match();
    await review();
    await type('Name of the referee', '  R. Zhou ');
    await press(SIGN);
    expect(text('R. Zhou confirms this result: 1 – 0')).toBeOnTheScreen();
    await press(YES);
    expect(server.state.signOffs).toMatchObject([{ name: 'R. Zhou', appointedName: 'T. Moyo' }]);
    expect(text('T. Moyo was appointed.')).toBeOnTheScreen();
  });

  it('the other team sees who signed and on whose phone, before it signs', async () => {
    const { server } = await match();
    server.refereeSigns('t.  moyo', 'away');
    await review();
    expectOrder('Signatures', "Referee: t.  moyo, typed on CAPS' phone", SIGN_HOME);
    // Only written differently.
    expect(text(/was appointed/)).toBeNull();
    expect(isDisabled(SIGN_HOME)).toBe(false);
  });

  it('shows on the other phone by itself, on a league scorer’s too', async () => {
    const { server } = await match();
    await review();
    server.refereeSigns('R. Zhou', null);
    await news();
    expect(text('Referee: R. Zhou, typed by a league scorer')).toBeOnTheScreen();
    expect(text('T. Moyo was appointed.')).toBeOnTheScreen();
  });

  it('needs a name, and nobody has to be appointed', async () => {
    await match({ officials: [] });
    await review();
    expect(text('Officials')).toBeNull();
    expect(field().props.value).toBe('');
    await press(SIGN);
    expect(text(/^Enter the name of the referee/)).toBeOnTheScreen();
    expect(find(YES)).toBeNull();
    await type('Name of the referee', 'R. Zhou');
    await press(SIGN);
    await press(YES);
    expect(text("Referee: R. Zhou, typed on Dynamos' phone")).toBeOnTheScreen();
  });

  it('is folded away when nobody asks for it, and the teams sign without', async () => {
    const { server } = await match({ must: false });
    await review();
    expect(text(FIRST)).toBeNull();
    expect(find(SIGN)).toBeNull();
    expect(isDisabled(SIGN_HOME)).toBe(false);
    await press(HERE);
    expect(field().props.value).toBe('T. Moyo');
    await press(SIGN_HOME);
    await press(YES);
    expect(signers(server)).toEqual(['HOME_TEAM']);
  });

  it('says that a team that has signed must then sign again', async () => {
    const { server } = await match({ must: false });
    server.signFor('away');
    await review();
    expect(text(/must sign again/)).toBeNull();
    await press(HERE);
    expect(text('CAPS has signed already, and must sign again after the referee.')).not.toBeNull();
    await press(SIGN);
    await press(YES);
    expect(signers(server)).toEqual(['REFEREE']);
    expect(text('CAPS has not signed yet')).toBeOnTheScreen();
  });

  it('can be corrected, also once both teams have signed', async () => {
    const { server } = await match();
    server.refereeSigns('T. Moyo', 'home', ME.id);
    server.signFor('away');
    server.signFor('home', ME.displayName, ME.id);
    await review();
    expect(text('Both teams have signed this result. It is official.')).toBeOnTheScreen();
    await press('Enter another referee');
    expect(
      text('Both teams have signed already, and must sign again after the referee.'),
    ).toBeOnTheScreen();
    await type('Name of the referee', 'R. Zhou');
    await press(SIGN);
    await press(YES);
    expect(signers(server)).toEqual(['REFEREE']);
    expect(text(/^This result is provisional/)).toBeOnTheScreen();
  });

  it('waits for the same things as the teams', async () => {
    const { server } = await match({ done: false });
    await review();
    expect(isDisabled(SIGN)).toBe(true);
    expect(screen.getAllByText('Dynamos must first say that everything is entered.')).toHaveLength(
      2,
    );
    await press("We've entered everything");
    expect(isDisabled(SIGN)).toBe(false);
    await act(async () => {
      offline();
      network.change({ isConnected: false, isInternetReachable: false });
    });
    expect(isDisabled(SIGN)).toBe(true);
    expect(sent()).toEqual([]);
    expect(await pending()).toEqual([]);
    expect(signers(server)).toEqual([]);
  });

  it('is not on a phone that records neither team, which says where', async () => {
    const { server } = await match();
    const seat = server.state.seats.find((s) => s.side === 'home');
    Object.assign(seat ?? {}, { deviceId: 'a third phone' });
    await start('/sign-off', FOOTBALL, null);
    expect(text(FIRST)).toBeOnTheScreen();
    expect(find(SIGN)).toBeNull();
    expect(text(/^The referee signs on a phone that records this match/)).toBeOnTheScreen();
  });

  it('is on that of a league scorer', async () => {
    const { server } = await match();
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides: [] });
    await start('/sign-off', FOOTBALL, null);
    await press(SIGN);
    await press(YES);
    expect(server.state.signOffs).toMatchObject([{ role: 'REFEREE', side: null }]);
  });
});

describe('when the answer does not come', () => {
  /** `arrives`: after the server has done it. */
  function losing(arrives: boolean): void {
    const normal = network.routes.get(REFEREE_SIGN) as (request: never) => unknown;
    network.on(REFEREE_SIGN, ((request: never) => {
      if (arrives) normal(request);
      return { status: 502, body: 'Bad gateway' };
    }) as never);
  }
  const sign = async () => {
    await press(SIGN);
    await press(YES);
  };

  it('says that the signature is there', async () => {
    await match();
    await review();
    losing(true);
    await sign();
    expect(text("Referee: T. Moyo, typed on Dynamos' phone")).toBeOnTheScreen();
    expect(text(/did not arrive/)).toBeNull();
    expect(sent()).toHaveLength(1);
  });

  it('or that it is not, and never sends it by itself', async () => {
    const { server } = await match();
    await review();
    losing(false);
    await sign();
    expect(text(/^The referee's signature did not arrive/)).toBeOnTheScreen();
    await advance(120_000);
    expect(sent()).toHaveLength(1);
    expect(signers(server)).toEqual([]);
  });

  it('or that of the referee before is not the new one', async () => {
    const { server } = await match();
    server.refereeSigns('T. Moyo', 'home', ME.id);
    await review();
    await press('Enter another referee');
    await type('Name of the referee', 'R. Zhou');
    losing(false);
    await sign();
    expect(text(/^The referee's signature did not arrive/)).toBeOnTheScreen();
  });

  it('says that it is there, too, when the same referee signs again', async () => {
    const { server } = await match();
    server.refereeSigns('T. Moyo', 'home', ME.id);
    await review();
    await press('Enter another referee');
    losing(false);
    await sign();
    expect(text(/did not arrive/)).toBeNull();
    expect(signers(server)).toEqual(['REFEREE']);
  });

  it('or that it is not, when the same name was typed on the other phone', async () => {
    const { server } = await match();
    server.refereeSigns('T. Moyo', 'away');
    await review();
    await press('Enter another referee');
    losing(false);
    await sign();
    expect(text(/^The referee's signature did not arrive/)).toBeOnTheScreen();
    expect(text("Referee: T. Moyo, typed on CAPS' phone")).toBeOnTheScreen();
  });

  it('or that nobody knows, until the server answers', async () => {
    await match();
    await review();
    losing(true);
    const normal = network.routes.get(STATE) as never;
    network.on(STATE, { status: 502, body: '' });
    await sign();
    expect(text(/^The server did not answer, so it is not known/)).toBeOnTheScreen();
    network.on(STATE, normal);
    await news();
    expect(text("Referee: T. Moyo, typed on Dynamos' phone")).toBeOnTheScreen();
    expect(text(/^The server did not answer/)).toBeNull();
  });

  it('is refused when the record changed, and then shows it', async () => {
    const { server, theirs } = await match();
    await review();
    await press(SIGN);
    theirs([{ ...GOAL, teamId: FOOTBALL.away.id, playerId: 'a4' }]);
    await press(YES);
    expect(text(/^The match record has changed since you opened it/)).toBeOnTheScreen();
    expect(signers(server)).toEqual([]);
  });

  it('says where, when this phone may not', async () => {
    await match();
    await review();
    network.on(REFEREE_SIGN, { status: 403, body: { message: 'scoring.teamForbidden' } });
    await sign();
    expect(text(/^The referee signs on a phone that records this match/)).toBeOnTheScreen();
  });
});

describe('the report', () => {
  it('has the officials, and who signed as the referee', async () => {
    const { server } = await match();
    await start('/report', FOOTBALL, ['home']);
    expectOrder('Officials', 'Referee: T. Moyo', 'Assistant referee 1: S. Dube', 'Signatures');
    expect(text('The referee has not signed yet')).toBeOnTheScreen();
    server.refereeSigns('R. Zhou', 'away');
    await news();
    expect(text("Referee: R. Zhou, typed on CAPS' phone")).toBeOnTheScreen();
    expect(text('The referee has not signed yet')).toBeNull();
    expect(text(/T\. Moyo was appointed\./)).toBeOnTheScreen();
  });

  it('warns that a correction clears what the referee signed', async () => {
    const { server } = await match();
    server.refereeSigns('T. Moyo', 'home');
    await start('/live', FOOTBALL, ['home']);
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    expect(text(/^Referee signed this result off/)).toBeOnTheScreen();
  });
});

describe('a match on one phone', () => {
  /** Dynamos 1, CAPS 0, by a league scorer. */
  function finished(must = true) {
    const server = football(ended(2, 90));
    Object.assign(server.pack, { officials: MOYO });
    server.state.refereeMustSign = must;
    server.receive(
      {
        ...{ deviceId: 'other', sentAt: Date.now() },
        ops: [GOAL, { kind: 'finish' as const }].map((op, i) => ({
          ...op,
          opId: `op-${i}`,
          at: Date.now(),
        })),
      },
      { name: 'Chipo', mySides: ['home', 'away'], teamSides: [] },
    );
    Object.assign(server.state, { seats: [], clockPhone: null });
    return server;
  }
  const REFEREE_ROW = /^Referee/;

  it('is provisional until the name of the referee is typed', async () => {
    const server = finished();
    await start('/report');
    expect(text('This result is provisional until the referee has signed it.')).toBeOnTheScreen();
    await press('Share result picture');
    expect(text(/^This result is provisional\. The picture says so/)).toBeOnTheScreen();
    await press('Cancel');
    await press('Sign off');
    expect(text('Has to sign this match')).toBeOnTheScreen();
    await choose(REFEREE_ROW);
    expect(screen.getByLabelText('Name').props.value).toBe('T. Moyo');
    await press('Sign off');
    await advance(500);
    expect(server.state.signOffs).toMatchObject([{ role: 'REFEREE', name: 'T. Moyo' }]);
    await screen.unmount();
    await open('/report');
    expect(text('This is the official result.')).toBeOnTheScreen();
  });

  it('keeps the name that was typed for each role, and none for another one', async () => {
    finished(false);
    await start('/sign-off');
    expect(text('Has to sign this match')).toBeNull();
    const value = () => screen.getByLabelText('Name').props.value as string;
    await choose(REFEREE_ROW);
    expect(value()).toBe('T. Moyo');
    await choose(/^Captain of Dynamos/);
    expect(value()).toBe('');
    await type('Name', 'Farai');
    await choose(REFEREE_ROW);
    expect(value()).toBe('T. Moyo');
    await type('Name', 'R. Zhou');
    await choose(/^Captain of Dynamos/);
    expect(value()).toBe('Farai');
    await choose(/^Captain of CAPS/);
    expect(value()).toBe('');
    await choose(REFEREE_ROW);
    expect(value()).toBe('R. Zhou');
  });

  it('says that the league confirmed it', async () => {
    const server = finished();
    server.state.signOffs = [
      {
        ...{ role: 'LEAGUE', method: 'league', name: 'Chipo', userId: 'admin' },
        ...{ reason: 'No referee came', appointedName: null, side: null },
        signedAt: NOW.toISOString(),
      },
    ];
    await start('/report');
    expect(text('The league has confirmed this result. It is official.')).toBeOnTheScreen();
    expect(text(/Reason: No referee came$/)).toBeOnTheScreen();
  });

  it('is no place for typed names of somebody who is linked to both teams', async () => {
    const server = finished();
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides: ['home', 'away'] });
    await start('/report', FOOTBALL, ['home', 'away']);
    expect(find('Sign off')).toBeNull();
    await screen.unmount();
    await open('/sign-off');
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(text(/^Only an admin or somebody with the scorer role/)).toBeOnTheScreen();
  });

  it('a refused name is told also while another entry waits', async () => {
    const server = finished();
    await start('/sign-off');
    // From then on they are a scorer of two teams, one of which another phone records.
    network.on('GET /orgs/*/scoring/fixtures/*', { status: 503, body: {} });
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides: ['home', 'away'] });
    server.give('Tendai', 'home');
    const { store } = await boot();
    await store.addAll(ME.id, FOOTBALL.id, [
      { ...{ kind: 'signOff', role: 'REFEREE', name: 'R' }, homeScore: 1, awayScore: 0 },
      GOAL,
    ]);
    await screen.unmount();
    await open('/report');
    await advance(5000);
    expect(text(/^1 sign-off on this phone doesn't count/)).toBeOnTheScreen();
  });
});
