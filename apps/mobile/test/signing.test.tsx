import type { SignInput, SideKey } from '@ss/sdk';
import type { NewOp } from '@ss/scoring';
import { act, screen, within } from 'expo-router/testing-library';
import { boot } from '@/boot';
import { appState, camera, network, shareSheet } from './fakes';
import {
  advance,
  BASKETBALL,
  basketball,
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
  signedIn,
  start,
  twice,
} from './play';
import { ME, serve, SIGN, STATE } from './server';

/** Both teams check the same record of a match, say that it is complete, and sign it. */

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL, BASKETBALL] });
});

const find = (name: string | RegExp) => screen.queryByRole('button', { name });
const text = (what: string | RegExp) => screen.queryByText(what);
const news = () => advance(35_000);
const sent = () => network.sent(SIGN).map(({ body }) => body as SignInput);

const HOME_GOAL = {
  kind: 'event' as const,
  type: 'goal',
  teamId: FOOTBALL.home.id,
  playerId: 'h9',
  period: 1,
  clockMs: 11 * MINUTE,
};
const AWAY_GOAL = {
  ...HOME_GOAL,
  teamId: FOOTBALL.away.id,
  playerId: 'a4',
  clockMs: 29 * MINUTE,
};
const LATE_GOAL = { ...HOME_GOAL, playerId: 'h7', period: 2, clockMs: 79 * MINUTE };
const DONE = (side: SideKey) => ({ kind: 'done' as const, side });
const SIGN_HOME = 'Sign for Dynamos';

type Server = ReturnType<typeof football>;
/** The phone of the other team. */
const caps = (server: Server) => server.phoneOf('Tendai', ['away']);

/**
 * Dynamos 2, CAPS 1. This phone recorded Dynamos, another one CAPS and the clock. `done`: both
 * teams have entered everything.
 */
async function match({ over = true, done = true, sides = ['home'] as SideKey[] } = {}) {
  const server = football(ended(2, 90));
  Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
  const { deviceId } = (await boot()).scoring;
  const ours = server.phoneOf(ME.displayName, sides, deviceId);
  // The entries of CAPS arrive first, though its goal came later.
  caps(server)([AWAY_GOAL, ...(done ? [DONE('away')] : [])]);
  ours([LATE_GOAL, HOME_GOAL, ...(done ? [DONE('home')] : [])]);
  if (over) caps(server)([{ kind: 'finish' }]);
  server.applied.length = 0;
  return { server, theirs: caps(server) };
}
const review = () => start('/sign-off', FOOTBALL, ['home']);
/** These texts are on the page, in this order. */
function expectOrder(...texts: (string | RegExp)[]): void {
  const all = screen.getAllByText(/./).map((e) => [e.props.children].flat().join(''));
  const at = texts.map((t) => all.findIndex((a) => (typeof t === 'string' ? a === t : t.test(a))));
  expect(texts.filter((_, i) => at[i] === -1)).toEqual([]);
  expect(at).toEqual([...at].sort((x, y) => x - y));
}
const isDisabled = (name: string) => button(name).props.accessibilityState.disabled as boolean;
const signers = ({ state }: Server) => state.signOffs.map(({ role }) => role);

describe('the review page', () => {
  it('shows the whole record in the order in which it is checked', async () => {
    const { server } = await match();
    const flagged = server.state.events.find((e) => e.teamId === FOOTBALL.home.id)?.id;
    caps(server)([{ kind: 'flag', side: 'away', about: { eventId: flagged }, note: 'Offside' }]);
    await review();
    expectOrder(
      'This result is provisional until both teams have signed it.',
      'Still to settle',
      /CAPS says this is wrong: Offside/,
      'What was recorded',
      'Lineup of Dynamos',
      'Starting (3): 1, 7, 9',
      'On the bench (2): 10, 11',
      'Lineup of CAPS',
      'Starting (2): 1, 4',
      'On the bench (1): 5',
      'Is everything entered?',
      'Dynamos has entered everything',
      'CAPS has entered everything',
      'Signatures',
      'Dynamos has not signed yet',
      'CAPS has not signed yet',
      SIGN_HOME,
    );
    expect(screen.getAllByLabelText(/Dynamos 2/).length).toBeGreaterThan(0);
  });

  it('has the entries of both teams by the minute, not as they arrived', async () => {
    await match();
    await review();
    const entries = [/^Goal, 9 Banda, 12'/, /^Goal, 4 Sibanda, 30'/, /^Goal, 7 Moyo, 80'/];
    expectOrder('What was recorded', ...entries);
  });

  it('settles a disagreement from there', async () => {
    const { server, theirs } = await match();
    const about = { eventId: server.state.events.find((e) => e.playerId === 'h9')?.id };
    theirs([{ kind: 'flag', side: 'away', about }]);
    await review();
    expect(isDisabled(SIGN_HOME)).toBe(true);
    const [first] = screen.getAllByRole('button', { name: /^Edit: Goal, 9 Banda.*says this is/ });
    await act(async () => first?.props.onClick?.({ stopPropagation() {}, persist() {} }));
    await advance(420);
    await press('Remove');
    await press('Yes, remove it');
    await advance(500);
    expect(text('There is nothing to settle.')).toBeOnTheScreen();
    expect(server.state.officialScore).toEqual({ home: 1, away: 1 });
    expect(isDisabled(SIGN_HOME)).toBe(false);
  });

  it('says who recorded a side that was covered', async () => {
    const { server } = await match();
    const seat = server.state.seats.find((s) => s.side === 'away');
    Object.assign(seat ?? {}, { kind: 'covering', name: 'Chipo' });
    await review();
    expect(text('Chipo recorded CAPS, as nobody from that team did.')).toBeOnTheScreen();
  });

  it('says that two entries may be one, where an admin added one that a team missed', async () => {
    const { server, theirs } = await match();
    const { deviceId } = (await boot()).scoring;
    const missing = { type: 'goal', period: 1, clockMs: 29 * MINUTE };
    // In the same minute as the goal that CAPS has entered.
    const ours = server.phoneOf(ME.displayName, ['home'], deviceId);
    ours([{ kind: 'flag', side: 'home', missing }]);
    const added = { ...AWAY_GOAL, playerId: 'a1', clockMs: 29 * MINUTE + 20_000 };
    server.decide(server.state.flags[0]?.id ?? '', 'upheld', added);
    theirs([{ ...AWAY_GOAL, clockMs: 60 * MINUTE, period: 2 }]);
    await review();
    expect(screen.getAllByText(/another entry like this in the same minute/)).toHaveLength(2);
    expect(find(/^(Edit|Disagree): Goal, 4 Sibanda, 30'.*another entry like this/)).not.toBeNull();
  });

  it('but not of what an admin added where nothing else is', async () => {
    const { server } = await match();
    const { deviceId } = (await boot()).scoring;
    const missing = { type: 'goal', period: 1, clockMs: 29 * MINUTE };
    server.phoneOf(ME.displayName, ['home'], deviceId)([{ kind: 'flag', side: 'home', missing }]);
    const added = { ...AWAY_GOAL, clockMs: 40 * MINUTE };
    server.decide(server.state.flags[0]?.id ?? '', 'upheld', added);
    await review();
    expect(text(/another entry like this/)).toBeNull();
  });

  it('puts two entries of one team, action and minute together, which are both right', async () => {
    const { server, theirs } = await match();
    // In the same minute as the goal of CAPS, and between its two entries.
    server.phoneOf(
      ME.displayName,
      ['home'],
      (await boot()).scoring.deviceId,
    )([{ ...HOME_GOAL, type: 'yellowCard', playerId: 'h7', clockMs: 29 * MINUTE + 10_000 }]);
    theirs([{ ...AWAY_GOAL, clockMs: 29 * MINUTE + 20_000 }]);
    await review();
    expect(text(/another entry like this/)).toBeNull();
    const names = screen.getAllByText(/, 30'/).map((e) => String(e.props.children));
    expect(names).toEqual([
      "Goal, 4 Sibanda, 30'",
      "Goal, 4 Sibanda, 30'",
      "Yellow Card, 7 Moyo, 30'",
    ]);
  });

  it('is reached from the match and from its report', async () => {
    await match();
    await start('', FOOTBALL, ['home']);
    await press('Check and sign');
    expect(find(SIGN_HOME)).not.toBeNull();
    await screen.unmount();
    await open('/report');
    expect(find('Sign off')).toBeNull();
    await press('Check and sign');
    expect(find(SIGN_HOME)).not.toBeNull();
  });
});

describe('the report', () => {
  const BANNER = 'This result is provisional until both teams have signed it.';
  const labels = () => screen.getAllByText(/./).map((e) => [e.props.children].flat().join(''));

  it('has the next step right after the result while a signature is missing, once', async () => {
    const { server } = await match();
    await start('/report', FOOTBALL, ['home']);
    expect(labels()[labels().indexOf(BANNER) + 1]).toBe('Check and sign');
    expect(screen.getAllByRole('button', { name: 'Check and sign' })).toHaveLength(1);
    // Once this team has signed, it is a page to look at like the others.
    server.signFor('home', 'Farai');
    await news();
    expect(labels().indexOf('Check and sign')).toBeGreaterThan(labels().indexOf('Signatures'));
    expect(screen.getAllByRole('button', { name: 'Check and sign' })).toHaveLength(1);
  });

  it.each<[string, SideKey[], SideKey | null]>([
    ['is linked to neither team', [], null],
    ['has signed for the other team', ['home', 'away'], 'away'],
  ])('has it further down for somebody who %s', async (_, teamSides, signed) => {
    const { server } = await match();
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides });
    if (signed) server.signFor(signed, ME.displayName, ME.id);
    await start('/report', FOOTBALL, ['home']);
    expect(labels().indexOf('Check and sign')).toBeGreaterThan(labels().indexOf('Signatures'));
  });

  it('shows what the teams disagree about at the entry, and what is missing', async () => {
    const { server, theirs } = await match();
    const about = { eventId: server.state.events.find((e) => e.playerId === 'h9')?.id };
    const missing = { type: 'redCard', period: 2, clockMs: 69 * MINUTE };
    theirs([
      { kind: 'flag', side: 'away', about, note: 'Offside' },
      { kind: 'flag', side: 'away', missing },
    ]);
    await start('/report', FOOTBALL, ['home']);
    expectOrder(
      'Timeline',
      /^Goal, 9 Banda, 12'/,
      'CAPS says this is wrong: Offside',
      /^Goal, 7 Moyo, 80'/,
      /Red Card, 70'/,
      'CAPS says something is missing',
    );
    server.decide(server.state.flags[0]?.id ?? '', 'dismissed');
    await news();
    expect(text(/says this is wrong/)).toBeNull();
  });
});

describe('"We\'ve entered everything"', () => {
  it('is said once for the side of this phone, next to how far the other one is', async () => {
    const { server } = await match({ done: false });
    await review();
    expect(text('CAPS has not said yet that everything is entered')).toBeOnTheScreen();
    await twice("We've entered everything");
    expect(server.applied.map((op) => op.kind)).toEqual(['done']);
    expect(text('Dynamos has entered everything')).toBeOnTheScreen();
    expect(find("We've entered everything")).toBeNull();
    expect(find(/CAPS.*everything/)).toBeNull();
  });

  it('is offered once the last period has ended, before the other phone finished the match', async () => {
    const { server } = await match({ over: false, done: false });
    await start('', FOOTBALL, ['home']);
    await press('Check and sign');
    await press("We've entered everything");
    expect(server.state.seats.find((s) => s.side === 'home')?.doneAt).not.toBeNull();
    expect(find(SIGN_HOME)).toBeNull();
  });

  it('but not while the match goes on', async () => {
    const { server } = await match({ over: false, done: false });
    Object.assign(server.state, ended(1, 45));
    await start('', FOOTBALL, ['home']);
    expect(find('Check and sign')).toBeNull();
    await screen.unmount();
    await open('/sign-off');
    expect(find("We've entered everything")).toBeNull();
  });

  it('waits on the phone without a connection', async () => {
    await match({ done: false });
    await review();
    await act(async () => {
      offline();
      network.change({ isConnected: false, isInternetReachable: false });
    });
    await press("We've entered everything");
    expect((await pending()).map((op) => op.kind)).toEqual(['done']);
    expect(text('Dynamos has entered everything · to send')).toBeOnTheScreen();
  });

  it('is there for each side of a phone that covers for the other team', async () => {
    const server = football(ended(2, 90));
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    const { deviceId } = (await boot()).scoring;
    server.receive(
      { deviceId, sentAt: Date.now(), ops: [], take: ['home', 'away'] },
      { name: ME.displayName, mySides: ['home'], teamSides: ['home'] },
    );
    await start('/sign-off', FOOTBALL, ['home', 'away']);
    await press("We've entered everything for Dynamos");
    await press("We've entered everything for CAPS");
    expect(server.applied).toMatchObject([DONE('home'), DONE('away')]);
  });
});

describe('why it cannot be signed yet, in words', () => {
  const reason = async (what: string | RegExp) => {
    expect(isDisabled(SIGN_HOME)).toBe(true);
    expect(text(what)).toBeOnTheScreen();
    await press(SIGN_HOME);
    expect(find('Yes, sign')).toBeNull();
    expect(sent()).toEqual([]);
  };

  it('no connection comes first', async () => {
    await match({ done: false });
    await review();
    await act(async () => {
      offline();
      network.change({ isConnected: false, isInternetReachable: false });
    });
    await reason('You need a connection to sign.');
    expect(text('Dynamos must first say that everything is entered.')).toBeNull();
  });

  it('the server is not reached, though the phone has a connection', async () => {
    await match();
    await review();
    network.on('GET /orgs/*/scoring/fixtures/*', { status: 503, body: {} });
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await advance(100);
    await reason('You need a connection to sign.');
  });

  it('something is unsent', async () => {
    const { server } = await match({ done: false });
    network.on('POST /orgs/*/scoring/fixtures/*/sync', { status: 503, body: {} });
    await review();
    await press("We've entered everything");
    await reason(/^Something on this phone has not been sent yet/);
    expect(server.applied).toEqual([]);
  });

  it('something of another user of the phone is unsent', async () => {
    await match();
    await review();
    await screen.unmount();
    const { store } = await boot();
    await store.addAll('u9', FOOTBALL.id, [{ ...HOME_GOAL, at: 0 } as NewOp]);
    await open('/sign-off');
    await reason(
      /^Something that someone else recorded on this phone has not been sent yet\. They/,
    );
  });

  it('the result is being updated', async () => {
    const { server } = await match();
    server.state.resultStale = true;
    await review();
    await reason('The result is being updated. You can sign in a moment.');
  });

  it('the teams disagree', async () => {
    const { theirs } = await match({ done: false });
    theirs([{ kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 0 } }]);
    await review();
    await reason('The teams still disagree about an entry. Settle that first, then sign.');
  });

  it('a side is not done, and which one', async () => {
    const { theirs } = await match({ done: false });
    await review();
    await reason('Dynamos must first say that everything is entered.');
    await press("We've entered everything");
    await reason('CAPS must first say that everything is entered.');
    theirs([DONE('away')]);
    await news();
    expect(isDisabled(SIGN_HOME)).toBe(false);
  });

  it('the team has signed already', async () => {
    const { server } = await match();
    server.signFor('home', 'Farai');
    await review();
    await reason('Dynamos has already signed.');
    expect(text(/^Farai · /)).toBeOnTheScreen();
  });

  it('they signed for the other team, to which they are linked too', async () => {
    const { server } = await match();
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides: ['home', 'away'] });
    server.signFor('away', ME.displayName, ME.id);
    await review();
    await reason(/^You have already signed for the other team/);
  });

  it('the entries make no valid result', async () => {
    const server = basketball(ended(4, 40));
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    const basket = { kind: 'event' as const, type: 'twoPointer', period: 1, clockMs: MINUTE };
    const away = server.phoneOf('Tendai', ['away']);
    const { deviceId } = (await boot()).scoring;
    const home = server.phoneOf(ME.displayName, ['home'], deviceId);
    home([{ ...basket, teamId: BASKETBALL.home.id, playerId: 'h4' }, DONE('home')]);
    away([{ kind: 'finish' }]);
    away([{ ...basket, teamId: BASKETBALL.away.id, playerId: 'a6' }, DONE('away')]);
    await start('/sign-off', BASKETBALL, ['home']);
    expect(isDisabled('Sign for Hoops')).toBe(true);
    expect(
      text(/^The entries make no valid result\. .*drawn result\. Correct that first\.$/),
    ).toBeOnTheScreen();
  });

  it('somebody who is linked to neither team signs for none', async () => {
    const { server } = await match();
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides: [] });
    await review();
    expect(find(/^Sign for/)).toBeNull();
    expect(text(/^Each team signs with an account that is linked to it/)).toBeOnTheScreen();
  });

  it('somebody of the team who recorded nothing can sign', async () => {
    const { server } = await match();
    const seat = server.state.seats.find((s) => s.side === 'home');
    Object.assign(seat ?? {}, { deviceId: 'a third phone', name: 'Farai' });
    await start('/sign-off', FOOTBALL, null);
    await press(SIGN_HOME);
    await press('Yes, sign');
    expect(signers(server)).toEqual(['HOME_TEAM']);
  });
});

describe('signing', () => {
  it('asks once with the score, and signs the state on the page', async () => {
    const { server } = await match();
    await review();
    const { recordHash } = server.state;
    await press(SIGN_HOME);
    expect(text('You confirm this result for Dynamos: 2 – 1')).toBeOnTheScreen();
    expect(sent()).toEqual([]);
    await twice('Yes, sign');
    expect(sent()).toEqual([{ side: 'home', recordHash }]);
    expect(signers(server)).toEqual(['HOME_TEAM']);
    expect(text(/^Rudo Moyo · /)).toBeOnTheScreen();
    expect(text('CAPS has not signed yet')).toBeOnTheScreen();
    expect(text('This result is provisional until both teams have signed it.')).toBeOnTheScreen();
    server.signFor('away');
    await news();
    expect(text('Both teams have signed this result. It is official.')).toBeOnTheScreen();
  });

  it('closes the question when the record changes while it is open', async () => {
    const { server, theirs } = await match();
    await review();
    await press(SIGN_HOME);
    theirs([{ ...AWAY_GOAL, clockMs: 50 * MINUTE, period: 2 }]);
    await news();
    expect(find('Yes, sign')).toBeNull();
    expect(text(/^The match record has changed since you opened it/)).toBeOnTheScreen();
    expect(sent()).toEqual([]);
    await press(SIGN_HOME);
    expect(text('You confirm this result for Dynamos: 2 – 2')).toBeOnTheScreen();
    expect(text(/^The match record has changed since you opened it/)).toBeNull();
    await press('Yes, sign');
    expect(signers(server)).toEqual(['HOME_TEAM']);
  });

  it('is refused when the record changed and this phone does not know, and then shows it', async () => {
    const { server, theirs } = await match();
    await review();
    await press(SIGN_HOME);
    theirs([{ ...AWAY_GOAL, clockMs: 50 * MINUTE, period: 2 }]);
    await press('Yes, sign');
    expect(signers(server)).toEqual([]);
    expect(text(/^The match record has changed since you opened it/)).toBeOnTheScreen();
    expect(find('Yes, sign')).toBeNull();
    expect(screen.getAllByLabelText(/Dynamos 2, CAPS 2|CAPS 2/).length).toBeGreaterThan(0);
    expect(sent()).toHaveLength(1);
  });

  /** The answer to a signature is lost. `arrives`: after the server has done it. */
  function losing(arrives: boolean): void {
    const normal = network.routes.get(SIGN) as (request: never) => unknown;
    network.on(SIGN, ((request: never) => {
      if (arrives) normal(request);
      return { status: 502, body: 'Bad gateway' };
    }) as never);
  }

  it('without an answer it asks the server, and says that the signature is there', async () => {
    const { server } = await match();
    await review();
    losing(true);
    await press(SIGN_HOME);
    await press('Yes, sign');
    expect(signers(server)).toEqual(['HOME_TEAM']);
    expect(text(/^Rudo Moyo · /)).toBeOnTheScreen();
    expect(text(/did not arrive/)).toBeNull();
    expect(find('Yes, sign')).toBeNull();
  });

  it('or that it is not, and never sends it again by itself', async () => {
    const { server } = await match();
    await review();
    losing(false);
    await press(SIGN_HOME);
    await press('Yes, sign');
    expect(text(/^Your signature did not arrive, so nothing is signed/)).toBeOnTheScreen();
    await advance(120_000);
    expect(sent()).toHaveLength(1);
    expect(await pending()).toEqual([]);
    expect(signers(server)).toEqual([]);
  });

  it('or that nobody knows, until the server answers', async () => {
    await match();
    await review();
    losing(true);
    const normal = network.routes.get(STATE) as never;
    network.on(STATE, { status: 502, body: '' });
    await press(SIGN_HOME);
    await press('Yes, sign');
    expect(text(/^The server did not answer, so it is not known/)).toBeOnTheScreen();
    network.on(STATE, normal);
    await news();
    expect(text(/^Rudo Moyo · /)).toBeOnTheScreen();
    expect(text(/^The server did not answer, so it is not known/)).toBeNull();
  });

  it('says it when the link to the team was removed', async () => {
    const { server } = await match();
    await review();
    network.on(SIGN, { status: 403, body: { message: 'scoring.teamForbidden' } });
    await press(SIGN_HOME);
    await press('Yes, sign');
    expect(text(/^You are not linked to this team/)).toBeOnTheScreen();
    expect(signers(server)).toEqual([]);
  });

  it('shows a name that is missing, and why the league confirmed the result', async () => {
    const { server } = await match();
    server.signFor('away', '');
    server.confirm('Chipo', 'Dynamos did not answer');
    await review();
    expect(text(/^Name not given · /)).toBeOnTheScreen();
    expect(text(/^Chipo · .* Reason: Dynamos did not answer$/)).toBeOnTheScreen();
    expect(text('The league has confirmed this result. It is official.')).toBeOnTheScreen();
    expect(find(/^Sign for/)).toBeNull();
  });
});

describe('after full time, with two teams', () => {
  it('a correction brings no finish, warns of the signatures and makes the result provisional', async () => {
    const { server } = await match();
    server.signFor('home', ME.displayName, ME.id);
    server.signFor('away');
    await start('/live', FOOTBALL, ['home']);
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    expect(text(/^Dynamos, CAPS signed this result off/)).toBeOnTheScreen();
    await press('Correct anyway');
    await advance(500);
    expect(server.applied.map((op) => op.kind)).toEqual(['void']);
    expect(server.state).toMatchObject({ signOffs: [], officialScore: { home: 1, away: 1 } });
    await screen.unmount();
    await open('/report');
    expect(text('This result is provisional until both teams have signed it.')).toBeOnTheScreen();
    expect(find('Finish again')).toBeNull();
  });

  it('a correction that leaves no valid result is saved, and the page says why there is none', async () => {
    const server = basketball(ended(4, 40));
    Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
    const basket = { kind: 'event' as const, type: 'twoPointer', period: 1, clockMs: MINUTE };
    const { deviceId } = (await boot()).scoring;
    server.phoneOf(
      ME.displayName,
      ['home'],
      deviceId,
    )([{ ...basket, teamId: BASKETBALL.home.id, playerId: 'h4' }]);
    server.phoneOf('Tendai', ['away'])([{ kind: 'finish' }]);
    server.state.clockPhone = null;
    server.applied.length = 0;
    await start('/live', BASKETBALL, ['home']);
    await press(/^Edit: Two Pointer/);
    await press('Remove');
    await press('Yes, remove it');
    await advance(500);
    expect(server.applied.map((op) => op.kind)).toEqual(['void']);
    expect(server.state).toMatchObject({ resultStale: true, officialScore: { home: 2, away: 0 } });
    await screen.unmount();
    await open('/report', BASKETBALL);
    expect(text(/the official result does not have that/)).toBeOnTheScreen();
    expect(find('Finish again')).toBeNull();
  });

  it('sharing asks first while the result is provisional, and no more once both signed', async () => {
    const { server } = await match();
    await start('/report', FOOTBALL, ['home']);
    await press('Share result picture');
    expect(text('Share this score?')).toBeOnTheScreen();
    expect(
      text('This result is provisional. The picture says so, but it can be forwarded.'),
    ).toBeOnTheScreen();
    await press('Cancel');
    expect(shareSheet.shared).toEqual([]);
    server.signFor('home');
    server.signFor('away', 'Farai', 'u3');
    await news();
    await press('Share result picture');
    expect(text('Share this score?')).toBeNull();
  });

  /** Shares the result, and gives the text of the picture as it was taken. */
  async function pictureText(asked: boolean): Promise<string> {
    let taken = () => {};
    camera.busy = new Promise((resolve) => (taken = resolve));
    await press('Share result picture');
    if (asked) await press('Share anyway');
    await advance(200);
    const card = screen.getByTestId('result-picture', { includeHiddenElements: true });
    const shown = within(card)
      .getAllByText(/./, { includeHiddenElements: true })
      .map((e) => [e.props.children].flat().join(''))
      .join(' | ');
    await act(async () => taken());
    await advance(100);
    return shown;
  }

  it('the picture says that a result is provisional, and nothing about it once confirmed', async () => {
    const { server } = await match();
    // The teams sign what the referee has signed.
    server.refereeSigns('T. Moyo', 'home');
    server.signFor('home', 'Rudo');
    await start('/report', FOOTBALL, ['home']);
    const before = await pictureText(true);
    expect(before).toMatch(/Dynamos/);
    expect(before).toMatch(/\| Provisional \|/);
    server.signFor('away', 'Farai', 'u3');
    await news();
    const after = await pictureText(false);
    expect(after).toMatch(/Dynamos/);
    expect(after).not.toMatch(/Provisional|Confirmed|official/i);
    // Nor who signed it, or for whom it waited.
    expect(before + after).not.toMatch(/Rudo|Farai|Moyo|Tendai|sign|refer/i);
  });

  it('nor does it say why the league confirmed it', async () => {
    const { server } = await match();
    server.confirm('Chipo', 'Checked with the referee');
    await start('/report', FOOTBALL, ['home']);
    expect(await pictureText(false)).not.toMatch(/Chipo|Checked|league has|Provisional/i);
  });

  it('a team takes nothing back once the league has confirmed, but can delete its rest', async () => {
    const { server } = await match({ done: false });
    server.confirm('Chipo', 'Checked with the referee');
    const store = (await boot()).store;
    await signedIn(['home']);
    offline();
    server.give('Farai', 'home');
    const now = Date.now();
    await store.savePack(ME.id, 'o1', server.answer(), { sentAt: now, receivedAt: now });
    await store.addAll(ME.id, FOOTBALL.id, [LATE_GOAL, DONE('home')]);
    await open('');
    expect(
      text("Farai now records Dynamos on another phone. 2 entries on this phone don't count."),
    ).toBeOnTheScreen();
    expect(find('Take back')).toBeNull();
    await press('Delete them');
    await press('Yes, delete');
    expect(await store.pending(FOOTBALL.id)).toEqual([]);
  });

  it('a late "everything is entered" is refused with its reason, and changes nothing', async () => {
    const { server } = await match({ done: false });
    server.confirm('Chipo', 'Checked with the referee');
    await signedIn(['home']);
    const { store } = await boot();
    const now = Date.now();
    await store.savePack(ME.id, 'o1', server.answer(), { sentAt: now, receivedAt: now });
    await store.addAll(ME.id, FOOTBALL.id, [DONE('home')]);
    await open('');
    await advance(1000);
    expect(server.state.verification).toBe('league');
    await press(/^Needs attention/);
    expect(text(/Saying that everything is entered/)).toBeOnTheScreen();
    expect(text('This match is over, so that can no longer change')).toBeOnTheScreen();
  });

  it('nobody of a team changes anything once the league has confirmed', async () => {
    const { server } = await match();
    server.confirm('Chipo', 'Checked with the referee');
    await start('/live', FOOTBALL, ['home']);
    expect(
      text(/^The league has confirmed this result, so your team can no longer change/),
    ).toBeOnTheScreen();
    expect(find(/^Edit:/)).toBeNull();
    expect(find(/^Disagree:/)).toBeNull();
    expect(find('Dynamos: Goal')).toBeNull();
  });
});
