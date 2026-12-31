import type { NewOp } from '@ss/scoring';
import type { ScoringOp } from '@ss/sdk';
import { render } from '@testing-library/react-native';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { PixelRatio, Platform } from 'react-native';
import { boot } from '@/boot';
import { I18nProvider } from '@/i18n';
import { ResultCard, type ResultCardData } from '@/scoring/ResultCard';
import { LOGO_MS } from '@/scoring/share';
import { appState, camera, disk, network, shareSheet } from './fakes';
import {
  advance,
  alerts,
  BASKETBALL,
  basketball,
  button,
  ended,
  FOOTBALL,
  football,
  goal,
  MINUTE,
  NETBALL,
  netball,
  NOW,
  offline,
  open,
  pending,
  press,
  RUGBY,
  running,
  start,
  SYNC,
  twice,
} from './play';
import { org, serve } from './server';

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL, NETBALL, RUGBY, BASKETBALL] });
});

const FULL = ended(2, 47);
type Server = ReturnType<typeof football>;
let logged = 0;
/** Something that was logged before, by a phone. */
function log(
  server: Server,
  type: string,
  playerId: string,
  period: number,
  minute: number,
  more: { secondaryPlayerId?: string } = {},
): void {
  const side = playerId.startsWith('h') ? 'home' : 'away';
  server.apply({
    kind: 'event',
    opId: `old${(logged += 1)}`,
    at: 0,
    type,
    teamId: server.pack.fixture[side].id,
    playerId,
    period,
    clockMs: (minute - 1) * MINUTE,
    ...more,
  });
}
/** Dynamos 2, CAPS 1 at full time. */
function played(state = FULL): Server {
  const server = football(state);
  log(server, 'goal', 'h9', 1, 12, { secondaryPlayerId: 'h7' });
  log(server, 'ownGoal', 'h7', 1, 47);
  log(server, 'substitution', 'h7', 2, 61, { secondaryPlayerId: 'h10' });
  log(server, 'goal', 'h10', 2, 80);
  return server;
}
/** The same, finished and signed by the referee. */
function finished(signed = true): Server {
  const server = played();
  server.apply({ kind: 'finish', opId: 'f', at: NOW.getTime() });
  if (signed) {
    server.apply({
      kind: 'signOff',
      opId: 's',
      at: NOW.getTime(),
      role: 'REFEREE',
      name: 'Tariro',
      homeScore: 2,
      awayScore: 1,
    });
  }
  server.applied.length = 0;
  return server;
}
const GOAL = {
  kind: 'event' as const,
  type: 'goal',
  teamId: FOOTBALL.home.id,
  playerId: 'h9',
  period: 2,
  clockMs: 81 * MINUTE,
};
/** Another user of this phone logged something that is not sent. Leaves the app. */
async function someoneElse(...ops: NewOp[]): Promise<void> {
  const { store } = await boot();
  await store.addAll('u2', FOOTBALL.id, ops);
  await screen.unmount();
}
const UNSENT = /^Something that someone else recorded on this phone hasn't been sent yet/;
const kinds = (ops: ScoringOp[]) => ops.map((op) => op.kind);
const text = (what: string | RegExp) => screen.getByText(what);
/** All text on screen, hidden or not, below an element. */
function textOf(element: { children: unknown[] }): string {
  return element.children
    .map((c) => (typeof c === 'string' ? c : textOf(c as { children: unknown[] })))
    .join(' ');
}
const picture = () => screen.queryByTestId('result-picture', { includeHiddenElements: true });

describe('finishing', () => {
  it('finishing asks first and shows the score', async () => {
    const server = played();
    await start();
    server.applied.length = 0;
    await press('Finish match');
    expect(text('Finish the match?')).toBeOnTheScreen();
    expect(text('Dynamos 2, CAPS 1')).toBeOnTheScreen();
    expect(screen.getAllByText('2nd half ended').length).toBeGreaterThan(1);
    expect(server.applied).toEqual([]);
    await advance(20_000);
    const confirmed = Date.now();
    await press('Yes, finish');
    expect(server.applied).toMatchObject([{ kind: 'finish', at: confirmed }]);
    // The report follows.
    expect(text('This is the official result.')).toBeOnTheScreen();
  });

  it('cancelling leaves the match open', async () => {
    const server = played();
    await start();
    server.applied.length = 0;
    await press('Finish match');
    await press('Cancel');
    expect(server.applied).toEqual([]);
    expect(button('Finish match')).toBeOnTheScreen();
  });

  it('warns, but does not stop, when it is early or something waits to be sent', async () => {
    const server = football(running(20));
    await start();
    network.on(SYNC, { status: 503 });
    await goal();
    await press('Finish match');
    expect(text(/^The clock says that the match is not over/)).toBeOnTheScreen();
    expect(text(/^1 action still waits/)).toBeOnTheScreen();
    await press('Yes, finish');
    expect(kinds(await pending())).toEqual(['event', 'finish']);
    expect(server.applied).toEqual([]);
    expect(text(/^Not official yet: 2 actions/)).toBeOnTheScreen();
  });

  it('says so when someone else has unsent actions on this phone', async () => {
    played();
    await start();
    await someoneElse(GOAL);
    await open();
    await press('Finish match');
    expect(text(/The official result will not have it/)).toBeOnTheScreen();
    await press('Yes, finish');
    // It is official, but without that goal.
    expect(text('The official result is Dynamos 2, CAPS 1.')).toBeOnTheScreen();
    expect(screen.getAllByText(UNSENT)).toHaveLength(1);
    expect(screen.queryByText(/^Not official yet/)).toBeNull();
    // What is on screen cannot be signed, and the picture says what it is.
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    await share(true);
    expect(shown).toMatch(/Dynamos.*3.*CAPS/);
    expect(shown).toMatch(/Not official yet/);
  });

  it('nobody signs a score that the official result will not have', async () => {
    played();
    await start();
    await someoneElse(GOAL);
    await open();
    network.down = true;
    await press('Finish match');
    await press('Yes, finish');
    expect(text(/^Not official yet: 1 action is/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Dynamos 3, CAPS 1')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
  });

  it('a level match offers extra time only once the period has ended', async () => {
    const server = basketball({ ...running(5), period: 4 });
    await start('/live', BASKETBALL);
    server.applied.length = 0;
    await press('Finish match');
    expect(text(/^This sport needs a winner.*end this period/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Start extra time' })).toBeNull();
  });

  it('a double tap finishes once', async () => {
    const server = played();
    await start();
    server.applied.length = 0;
    await press('Finish match');
    await twice('Yes, finish');
    expect(kinds(server.applied)).toEqual(['finish']);
  });

  it('that could not be saved says so in the question', async () => {
    played();
    await start();
    disk.broken = /INSERT INTO ops/;
    await press('Finish match');
    await press('Yes, finish');
    expect(alerts().join()).toMatch(/This phone could not save that/);
    disk.broken = null;
    await press('Yes, finish');
    expect(text('This is the official result.')).toBeOnTheScreen();
  });

  it('a level basketball match offers overtime instead', async () => {
    const server = basketball(ended(4, 10));
    log(server, 'twoPointer', 'h4', 1, 2);
    log(server, 'twoPointer', 'a6', 2, 12);
    await start('/live', BASKETBALL);
    server.applied.length = 0;
    await press('Finish match');
    expect(text('The scores are level')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Yes, finish' })).toBeNull();
    // The page behind the question has the same button.
    const offer = screen.getAllByRole('button', { name: 'Start extra time' }).at(-1);
    if (offer) await fireEvent.press(offer);
    await advance(420);
    expect(server.applied).toMatchObject([
      { kind: 'clock', period: 5, running: true, periodEnded: false, elapsedMs: 0 },
    ]);
    expect(screen.queryByText('The scores are level')).toBeNull();
  });

  it('a level basketball match before the end offers neither', async () => {
    basketball({ ...running(5), period: 2 });
    await start('/live', BASKETBALL);
    await press('Finish match');
    expect(text(/^This sport needs a winner/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Start extra time' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yes, finish' })).toBeNull();
  });

  it('a level football match can be finished', async () => {
    const server = football(FULL);
    await start();
    await press('Finish match');
    await press('Yes, finish');
    expect(kinds(server.applied)).toEqual(['finish']);
  });

  it('names what the server would refuse, and corrects it in the same panel', async () => {
    const server = netball(ended(4, 15));
    log(server, 'goal', 'h1', 1, 3);
    log(server, 'goal', 'h3', 2, 20);
    await start('/live', NETBALL);
    server.applied.length = 0;
    const named = screen.getAllByText("Goal, 3 Q WA, 20'").length;
    await press('Finish match');
    // The page behind the question names it too.
    expect(screen.getAllByText("Goal, 3 Q WA, 20'")).toHaveLength(named + 1);
    expect(text('A player in that position cannot do this')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Yes, finish' })).toBeNull();
    const panels = () => screen.container.queryAll((e) => e.type === 'Modal');
    const [panel] = panels();
    await press('Correct this action');
    await press(/^Player: 3 Q WA/);
    await press(/^2 Q GA/);
    await press('Save changes');
    expect(panels()).toHaveLength(1);
    expect(panels()[0] === panel).toBe(true);
    await press('Yes, finish');
    expect(kinds(server.applied)).toEqual(['void', 'event', 'finish']);
  });
});

describe('the report', () => {
  it('the report is complete with no connection', async () => {
    finished();
    await start('');
    await screen.unmount();
    offline();
    await open('/report');
    // By period; the own goal counts for the other team.
    expect(screen.getByLabelText('1st half: Dynamos 1, CAPS 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('2nd half: Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(screen.getByLabelText('Dynamos 2, CAPS 1')).toBeOnTheScreen();
    // The timeline, in the order of play.
    const all = textOf(screen.container);
    const order = ["Goal, 9 Banda, 12', assist: 7 Moyo", "Own Goal, 7 Moyo, 45+2'", "80'"];
    expect(order.map((what) => all.indexOf(what)).every((at, i, a) => at > (a[i - 1] ?? 0))).toBe(
      true,
    );
    // Lineups with minutes and stats.
    expect(text('9 Banda')).toBeOnTheScreen();
    expect(text('Starting · Forward · 90 min · Goals: 1')).toBeOnTheScreen();
    expect(text('Starting · 60 min · Assists: 1 · Own goals: 1')).toBeOnTheScreen();
    expect(text('On the bench · 30 min · Goals: 1')).toBeOnTheScreen();
    expect(screen.getAllByText('On the bench · 0 min')).toHaveLength(2);
    expect(text('4 Sibanda')).toBeOnTheScreen();
    expect(text(/^Tariro/)).toBeOnTheScreen();
  });

  it('has every action, also of a match with many', async () => {
    const server = netball(ended(4, 15));
    for (let minute = 1; minute <= 40; minute++) {
      log(server, 'goal', 'h1', Math.ceil(minute / 15), minute);
    }
    server.apply({ kind: 'finish', opId: 'f', at: NOW.getTime() });
    await start('/report', NETBALL);
    expect(screen.getAllByText(/^Goal, 1 Q GS/)).toHaveLength(40);
  });

  it('is offered on the page of the match', async () => {
    finished();
    await start('');
    await press('Match report');
    expect(text('This is the official result.')).toBeOnTheScreen();
  });

  it('says that it is not official while actions wait, and follows when they are sent', async () => {
    const server = played();
    await start();
    network.down = true;
    await press('Finish match');
    await press('Yes, finish');
    expect(text(/^Not official yet: 1 action/)).toBeOnTheScreen();
    network.down = false;
    await advance(15_000);
    expect(text('This is the official result.')).toBeOnTheScreen();
    expect(server.state.status).toBe('COMPLETED');
  });

  it('a sign-off that waits does not make the result less official', async () => {
    finished(false);
    await start('/report');
    network.down = true;
    await press('Sign off');
    await sign('Referee', 'Tariro');
    await press('Back to the report');
    expect(text('This is the official result.')).toBeOnTheScreen();
    expect(text(/^Tariro.*to send$/)).toBeOnTheScreen();
  });

  it('a refused finish is said in words until the match is finished again', async () => {
    const server = played();
    server.refuse = (op) => (op.kind === 'finish' ? 'results.playerNotInLineup' : null);
    await start();
    await press('Finish match');
    await press('Yes, finish');
    expect(alerts().join()).toMatch(
      /^Not official: the server did not accept that the match was finished. An event names/,
    );
    server.refuse = () => null;
    await press('Score this match');
    await press('Finish match');
    await press('Yes, finish');
    expect(alerts()).toEqual([]);
    expect(text('This is the official result.')).toBeOnTheScreen();
    expect(await (await boot()).store.problems(FOOTBALL.id)).toEqual([]);
  });

  it('a typed result on the server is explained', async () => {
    const server = played();
    await start();
    network.down = true;
    await press('Finish match');
    await press('Yes, finish');
    server.typeResult(3, 2);
    network.down = false;
    await advance(15_000);
    expect(alerts().join()).toMatch(/An admin has already entered a result/);
    expect(screen.getByLabelText('Dynamos 3, CAPS 2')).toBeOnTheScreen();
    expect(text(/^What was logged on phones comes to Dynamos 2, CAPS 1/)).toBeOnTheScreen();
    expect(screen.queryByText('This is the official result.')).toBeNull();
    // The picture has that score, and no times that do not belong to it.
    await share();
    expect(shown).toMatch(/Dynamos 3/);
    expect(shown).not.toMatch(/12'/);
  });

  it('says that actions arrived after the result, and finishes again', async () => {
    const server = finished();
    log(server, 'goal', 'a4', 2, 85);
    server.applied.length = 0;
    await start('/report');
    expect(
      text('The official result is Dynamos 2, CAPS 1. Actions arrived later.'),
    ).toBeOnTheScreen();
    expect(screen.queryByText('This is the official result.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    await press('Finish again');
    expect(text('Finish the match again?')).toBeOnTheScreen();
    expect(screen.getAllByText('Dynamos 2, CAPS 2').length).toBeGreaterThan(0);
    expect(screen.queryByText(/^The clock says/)).toBeNull();
    expect(server.applied).toEqual([]);
    await press('Yes, finish');
    expect(kinds(server.applied)).toEqual(['finish']);
    expect(text('This is the official result.')).toBeOnTheScreen();
    expect(screen.queryByText('Finish the match again?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Finish again' })).toBeNull();
    expect(button('Sign off')).toBeOnTheScreen();
  });

  it('warns that finishing again clears the sign-offs', async () => {
    const server = finished(false);
    log(server, 'goal', 'a4', 2, 85);
    // What an older server left: signed before that goal.
    server.state.signOffs = [
      {
        role: 'REFEREE',
        method: 'typed',
        name: 'Tariro',
        userId: null,
        reason: null,
        appointedName: null,
        side: null,
        signedAt: NOW.toISOString(),
      },
    ];
    await start('/report');
    await press('Finish again');
    expect(text(/^Referee signed off already. That is cleared/)).toBeOnTheScreen();
  });

  it('a refused finish of a finished match can be made again', async () => {
    const server = finished(false);
    log(server, 'goal', 'a4', 2, 85);
    server.applied.length = 0;
    server.refuse = (op) => (op.kind === 'finish' ? 'results.playerNotInLineup' : null);
    await start('/report');
    await press('Finish again');
    await press('Yes, finish');
    expect(alerts().join()).toMatch(/^Not official: the server did not accept/);
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    server.refuse = () => null;
    await press('Finish again');
    await press('Yes, finish');
    expect(alerts()).toEqual([]);
    expect(text('This is the official result.')).toBeOnTheScreen();
  });

  it('what someone else has unsent does not hide that actions arrived later', async () => {
    const server = finished();
    log(server, 'goal', 'a4', 2, 85);
    server.applied.length = 0;
    await start('/report');
    await someoneElse(GOAL);
    await open('/report');
    expect(
      text('The official result is Dynamos 2, CAPS 1. Actions arrived later.'),
    ).toBeOnTheScreen();
    expect(screen.getAllByText(UNSENT)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    await press('Finish again');
    // The score that becomes official is without their goal.
    expect(text('Dynamos 2, CAPS 2')).toBeOnTheScreen();
    expect(text(/isn't in this score/)).toBeOnTheScreen();
    await press('Yes, finish');
    expect(kinds(server.applied)).toEqual(['finish']);
    expect(text('The official result is Dynamos 2, CAPS 2.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Finish again' })).toBeNull();
  });

  it('nor that the match cannot be finished as it is, or that a finish was refused', async () => {
    const server = finished(false);
    log(server, 'goal', 'a4', 2, 85);
    // Only a finish finds out that this one is wrong.
    server.refuse = (op) => (op.kind === 'finish' ? 'results.playerNotInLineup' : null);
    await start('/report');
    await press('Finish again');
    await press('Yes, finish');
    await someoneElse(GOAL);
    await open('/report');
    expect(alerts().join()).toMatch(/^Not official: the server did not accept/);
    expect(screen.getAllByText(UNSENT)).toHaveLength(1);
    expect(button('Finish again')).toBeOnTheScreen();
    await screen.unmount();

    const level = basketball(ended(4, 10));
    log(level, 'twoPointer', 'h4', 1, 2);
    level.apply({ kind: 'finish', opId: 'f', at: 0 });
    log(level, 'twoPointer', 'a6', 2, 12);
    await start('/report', BASKETBALL);
    const { store } = await boot();
    await screen.unmount();
    // With it there would be a winner, but the server does not have it.
    await store.add('u2', BASKETBALL.id, {
      kind: 'event',
      type: 'twoPointer',
      teamId: BASKETBALL.home.id,
      playerId: 'h4',
      period: 2,
      clockMs: 13 * MINUTE,
    });
    await open('/report', BASKETBALL);
    expect(alerts().join()).toMatch(/^The actions were changed after the end/);
    expect(screen.getAllByText(UNSENT)).toHaveLength(1);
    await press('Finish again');
    expect(text(/^This sport needs a winner.*Correct the actions/)).toBeOnTheScreen();
  });

  it('what someone else has unsent does not bring back an old refusal', async () => {
    const server = played();
    server.refuse = (op) => (op.kind === 'finish' ? 'results.playerNotInLineup' : null);
    await start();
    await press('Finish match');
    await press('Yes, finish');
    server.apply({ kind: 'finish', opId: 'web', at: 0 });
    await someoneElse(GOAL);
    await open('/report');
    expect(text('The official result is Dynamos 2, CAPS 1.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Not official/)).toBeNull();
  });

  it('nor does it stop a new finish that the server would accept', async () => {
    const server = basketball(ended(4, 10));
    log(server, 'twoPointer', 'h4', 1, 2);
    server.apply({ kind: 'finish', opId: 'f', at: 0 });
    log(server, 'freeThrow', 'h4', 2, 12);
    server.applied.length = 0;
    await start('/report', BASKETBALL);
    const { store } = await boot();
    await screen.unmount();
    // With it the scores would be level.
    await store.add('u2', BASKETBALL.id, {
      kind: 'event',
      type: 'threePointer',
      teamId: BASKETBALL.away.id,
      playerId: 'a6',
      period: 2,
      clockMs: 13 * MINUTE,
    });
    await open('/report', BASKETBALL);
    await press('Finish again');
    await press('Yes, finish');
    expect(kinds(server.applied)).toEqual(['finish']);
    expect(server.state.officialScore).toEqual({ home: 3, away: 0 });
  });

  it("someone else's unsent sign-off leaves the result official", async () => {
    finished(false);
    await start('/report');
    await someoneElse({
      kind: 'signOff',
      role: 'REFEREE',
      name: 'Tariro',
      homeScore: 2,
      awayScore: 1,
    });
    await open('/report');
    expect(text('The official result is Dynamos 2, CAPS 1.')).toBeOnTheScreen();
    expect(screen.getAllByText(UNSENT)).toHaveLength(1);
    expect(screen.queryByText(/\d actions?/)).toBeNull();
    await share();
    expect(shown).not.toMatch(/Not official/);
  });

  it('someone without a team in it cannot finish again', async () => {
    serve({ orgs: [org('o1', 'Harare League', ['TEAM_MANAGER'])], fixtures: [FOOTBALL] });
    const server = finished(false);
    server.pack.mySides = [];
    log(server, 'goal', 'a4', 2, 85);
    await start('/report', FOOTBALL, null);
    expect(text(/Actions arrived later/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Finish again' })).toBeNull();
  });

  it('a refused finish is history once the match is official, whoever finished it', async () => {
    const server = played();
    server.refuse = (op) => (op.kind === 'finish' ? 'results.playerNotInLineup' : null);
    await start();
    await press('Finish match');
    await press('Yes, finish');
    expect(alerts().join()).toMatch(/^Not official: the server/);
    // An admin puts it right on the website.
    server.apply({ kind: 'finish', opId: 'web', at: 0 });
    await screen.unmount();
    await open('/report');
    expect(text('This is the official result.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Not official/)).toBeNull();
    expect(button('Sign off')).toBeOnTheScreen();
  });

  it('a level score after the end is corrected, not played on', async () => {
    const server = basketball(ended(4, 10));
    log(server, 'twoPointer', 'h4', 1, 2);
    server.apply({ kind: 'finish', opId: 'f', at: 0 });
    log(server, 'twoPointer', 'a6', 2, 12);
    await start('/report', BASKETBALL);
    expect(alerts().join()).toMatch(/^The actions were changed after the end/);
    await press('Finish again');
    expect(text(/^This sport needs a winner.*Correct the actions/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Start extra time' })).toBeNull();
  });

  it('of a match that is not finished says so, and gives no minutes', async () => {
    played(running(20));
    await start('/report');
    expect(text(/^This match is not finished/)).toBeOnTheScreen();
    expect(screen.queryByText(/\d min/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
  });
});

async function sign(role: string | RegExp, name: string): Promise<void> {
  await fireEvent.press(screen.getByRole('radio', { name: role }));
  await fireEvent.changeText(screen.getByLabelText('Name'), name);
  await advance(600);
  await press('Sign off');
}

describe('signing off', () => {
  it('a sign-off works offline and is sent later', async () => {
    const server = finished(false);
    await start('/sign-off');
    network.down = true;
    expect(text(/^I confirm that this result is right: Dynamos 2, CAPS 1/)).toBeOnTheScreen();
    await sign('Captain of Dynamos', '  Banda  ');
    expect(screen.getByLabelText('Name').props.value).toBe('');
    await sign('Referee', 'Tariro');
    expect(await pending()).toMatchObject([
      { kind: 'signOff', role: 'HOME_CAPTAIN', name: 'Banda' },
      { kind: 'signOff', role: 'REFEREE', name: 'Tariro' },
    ]);
    expect(screen.getByRole('radio', { name: /^Captain of Dynamos, Signed: Banda/ })).toBeTruthy();
    expect(server.state.signOffs).toEqual([]);
    network.down = false;
    await advance(15_000);
    expect(server.state.signOffs).toMatchObject([{ name: 'Banda' }, { name: 'Tariro' }]);
  });

  it('works right after a finish that is not sent yet', async () => {
    const server = played();
    await start();
    server.applied.length = 0;
    network.down = true;
    await press('Finish match');
    await press('Yes, finish');
    await press('Sign off');
    await sign('Referee', 'Tariro');
    expect(kinds(await pending())).toEqual(['finish', 'signOff']);
    network.down = false;
    await advance(15_000);
    expect(kinds(server.applied)).toEqual(['finish', 'signOff']);
  });

  it('carries the score that was signed, and a sign-off of another one is refused in words', async () => {
    const server = finished(false);
    await start('/sign-off');
    network.down = true;
    await sign('Referee', 'Tariro');
    expect(await pending()).toMatchObject([{ kind: 'signOff', homeScore: 2, awayScore: 1 }]);
    // Meanwhile an admin entered another result.
    server.typeResult(3, 2);
    network.down = false;
    await advance(15_000);
    expect(server.state.signOffs).toEqual([]);
    await screen.unmount();
    await open('/report');
    expect(text('Nobody has signed off yet.')).toBeOnTheScreen();
    await press(/^Needs attention/);
    expect(text(/^The official result is not the score that was signed/)).toBeOnTheScreen();
  });

  it('is closed while the score on screen is not the official one', async () => {
    const server = finished(false);
    log(server, 'goal', 'a4', 2, 85);
    await start('/sign-off');
    expect(text(/^The score on this phone is not the official result/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('asks for who and a name that can be saved', async () => {
    finished(false);
    await start('/sign-off');
    await press('Sign off');
    expect(alerts()).toEqual(['Choose who is signing.']);
    await sign('Referee', '   ');
    expect(alerts()).toEqual(['Enter your name, with at most 120 characters.']);
    await sign('Referee', 'A\u0007B');
    expect(alerts()).toEqual(['Enter your name, with at most 120 characters.']);
    expect(await pending()).toEqual([]);
  });

  it('that could not be saved keeps what was typed', async () => {
    finished(false);
    await start('/sign-off');
    disk.broken = /INSERT INTO ops/;
    await sign('Referee', 'Tariro');
    expect(alerts().join()).toMatch(/This phone could not save that/);
    expect(screen.getByLabelText('Name').props.value).toBe('Tariro');
  });

  it('is not possible before the end, nor without a team in the match', async () => {
    played();
    await start('/sign-off');
    expect(text(/^The match can be signed off once it is finished/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
    await screen.unmount();

    serve({ orgs: [org('o1', 'Harare League', ['TEAM_MANAGER'])], fixtures: [FOOTBALL] });
    finished().pack.mySides = [];
    await start('/sign-off', FOOTBALL, null);
    expect(screen.queryByLabelText('Name')).toBeNull();
  });
});

describe('a sign-off by somebody who may not give one', () => {
  const REFUSED = /^1 sign-off on this phone doesn't count/;
  const HOME_ONLY = { mySides: ['home' as const], teamSides: ['home' as const] };
  const ONLY = /Only an admin or somebody with the scorer role can take sign-offs/;
  const count = () => network.sent(SYNC).length;

  /** A name typed without a signal, by a scorer who then has only one team left. */
  async function lost(sides: object = HOME_ONLY): Promise<Server> {
    const server = finished(false);
    await start('/sign-off');
    network.down = true;
    await sign('Referee', 'Tariro');
    await screen.unmount();
    Object.assign(server.pack, sides);
    network.down = false;
    return server;
  }

  it('is not offered to a scorer of one team', async () => {
    Object.assign(finished(false).pack, HOME_ONLY);
    await start('/report', FOOTBALL, ['home']);
    expect(text('This is the official result.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    await screen.unmount();
    await open('/sign-off');
    expect(text(ONLY)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('is kept, does not look signed, and is not sent over and over', async () => {
    const server = await lost();
    await open('/report');
    await advance(1000);
    expect(text(REFUSED)).toBeOnTheScreen();
    expect(text(ONLY)).toBeOnTheScreen();
    expect(text('Nobody has signed off yet.')).toBeOnTheScreen();
    expect(screen.queryByText(/Tariro/)).toBeNull();
    expect(text('Up to date')).toBeOnTheScreen();
    expect(text('This is the official result.')).toBeOnTheScreen();
    const before = count();
    expect(before).toBeGreaterThan(0);
    await advance(2 * MINUTE);
    expect(count()).toBe(before);
    expect(kinds(await pending())).toEqual(['signOff']);
    expect(server.state.signOffs).toEqual([]);
  });

  it('can be deleted, and nothing else is', async () => {
    await lost();
    await (await boot()).store.addAll('u2', FOOTBALL.id, [GOAL]);
    await open('/report');
    await advance(1000);
    await press('Delete them');
    expect(text('Delete 1 sign-off?')).toBeOnTheScreen();
    await press('Yes, delete');
    expect(kinds(await pending())).toEqual(['event']);
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  it('is sent once the right to it is back', async () => {
    const server = await lost();
    await open('/report');
    await advance(1000);
    Object.assign(server.pack, { mySides: ['home', 'away'], teamSides: [] });
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await advance(1000);
    expect(server.state.signOffs).toMatchObject([{ name: 'Tariro' }]);
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(text(/^Tariro/)).toBeOnTheScreen();
  });

  it('says the same to somebody who is linked to both teams, once the server has', async () => {
    await lost({ mySides: ['home', 'away'], teamSides: ['home', 'away'] });
    await open('/sign-off');
    await advance(1000);
    expect(text(REFUSED)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
    const before = count();
    await advance(2 * MINUTE);
    expect(count()).toBe(before);
  });

  it('is not sent over and over from outside the match either', async () => {
    await lost();
    await renderRouter('./app', { initialUrl: '/settings' });
    await advance(5000);
    const before = count();
    expect(before).toBeGreaterThan(0);
    await advance(5 * MINUTE);
    expect(count()).toBe(before);
  });

  it('is named with its reason when logging out', async () => {
    await lost();
    await renderRouter('./app', { initialUrl: '/settings' });
    await advance(1000);
    await press('Log out');
    await press('Send now');
    await advance(1000);
    expect(alerts().join()).toMatch(/^Not everything could be sent, because you may not take/);
    expect(alerts().join()).not.toMatch(/postponed/);
    await press('Delete them');
    expect(await pending()).toEqual([]);
  });
});

describe('after full time', () => {
  it('correcting a goal afterwards clears the sign-offs, after a warning', async () => {
    const server = finished();
    await start();
    network.down = true;
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    expect(text(/^Referee signed this result off. A correction clears that/)).toBeOnTheScreen();
    await press('Cancel');
    expect(await pending()).toEqual([]);
    await press('Yes, remove it');
    await press('Correct anyway');
    expect(kinds(await pending())).toEqual(['void', 'finish']);
    network.down = false;
    await advance(15_000);
    expect(kinds(server.applied)).toEqual(['void', 'finish']);
    expect(server.state.signOffs).toEqual([]);
    await screen.unmount();
    await open('/report');
    expect(text('Nobody has signed off yet.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Dynamos 1, CAPS 1')).toBeOnTheScreen();
  });

  it('warns of a sign-off that arrived while the correction was made, and keeps the answers', async () => {
    const server = finished(false);
    await start();
    await press(/^Edit: Goal, 9 Banda/);
    await press(/^Player: 9 Banda/);
    await press(/^1 Zuva/);
    server.state.signOffs = [
      {
        role: 'REFEREE',
        method: 'typed',
        name: 'Tariro',
        userId: null,
        reason: null,
        appointedName: null,
        side: null,
        signedAt: NOW.toISOString(),
      },
    ];
    server.state.revision += 1;
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await advance(100);
    await press('Save changes');
    expect(text(/^Referee signed this result off/)).toBeOnTheScreen();
    expect(server.applied).toEqual([]);
    await press('Cancel');
    expect(button(/^Player: 1 Zuva/)).toBeOnTheScreen();
    await press('Save changes');
    await press('Correct anyway');
    expect(server.applied).toMatchObject([
      { kind: 'void' },
      { kind: 'event', playerId: 'h1', replaces: { eventOpId: expect.any(String) } },
      { kind: 'finish' },
    ]);
  });

  it('a correction of what an admin removed meanwhile does not bring it back', async () => {
    const server = finished(false);
    await start();
    network.down = true;
    await press(/^Edit: Goal, 9 Banda/);
    await press(/^Player: 9 Banda/);
    await press(/^1 Zuva/);
    await press('Save changes');
    for (const event of server.state.events) if (event.playerId === 'h9') event.voided = true;
    server.state.revision += 1;
    network.down = false;
    await advance(15_000);
    expect(server.state.officialScore).toEqual({ home: 1, away: 1 });
    expect(screen.getByLabelText('Dynamos 1, CAPS 1')).toBeOnTheScreen();
    await press(/^Needs attention/);
    expect(text(/^Someone else had already removed this action/)).toBeOnTheScreen();
  });

  it('nor do two corrections of it in a row, also when they are answered in two parts', async () => {
    const server = finished(false);
    await start();
    network.down = true;
    for (const [from, to] of [
      [9, /^1 Zuva/],
      [1, /^9 Banda/],
    ] as const) {
      await press(new RegExp(`^Edit: Goal, ${from} `));
      await press(new RegExp(`^Player: ${from} `));
      await press(to);
      await press('Save changes');
    }
    const ops = await pending();
    expect(kinds(ops)).toEqual(['void', 'event', 'finish', 'void', 'event', 'finish']);
    for (const event of server.state.events) if (event.playerId === 'h9') event.voided = true;
    server.state.revision += 1;
    // The first three are answered, the others are not.
    const { store } = await boot();
    const [removal, again] = ops;
    if (!removal || !again) throw new Error('nothing saved');
    await act(async () => {
      const at = { sentAt: Date.now(), receivedAt: Date.now() };
      server.refuse = (o) => (o.opId === again.opId ? 'scoring.eventRemoved' : null);
      await store.settle(
        FOOTBALL.id,
        [
          { opId: removal.opId, outcome: 'applied' },
          { opId: again.opId, outcome: 'rejected', error: 'scoring.eventRemoved' },
        ],
        server.answer().state,
        at,
      );
    });
    await screen.unmount();
    await open();
    expect(screen.getByLabelText('Dynamos 1, CAPS 1')).toBeOnTheScreen();
  });

  it('asks nothing when nobody signed, and still finishes again', async () => {
    const server = finished(false);
    await start();
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    expect(kinds(server.applied)).toEqual(['void', 'finish']);
  });

  it('saves the correction and the finish, or neither', async () => {
    finished(false);
    await start();
    network.down = true;
    disk.broken = /INSERT INTO ops.*"finish"/;
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    expect(alerts().join()).toMatch(/This phone could not save that/);
    expect(await pending()).toEqual([]);
  });

  it('an action that was forgotten brings a new finish, and warns', async () => {
    const server = finished();
    await start();
    await press('CAPS: Goal');
    await press(/^4 Sibanda/);
    expect(text(/^Referee signed this result off/)).toBeOnTheScreen();
    expect(server.applied).toEqual([]);
    await press('Correct anyway');
    expect(kinds(server.applied)).toEqual(['event', 'finish']);
  });

  it('so does one without a player', async () => {
    const server = football({ ...ended(2, 40) }, RUGBY);
    server.apply({ kind: 'finish', opId: 'f', at: 0 });
    const captain = { role: 'HOME_CAPTAIN', name: 'Banda', homeScore: 0, awayScore: 0 } as const;
    server.apply({ kind: 'signOff', opId: 's', at: 0, ...captain });
    server.applied.length = 0;
    await start('/live', RUGBY);
    await press('Sables: Penalty Try');
    expect(text(/^Captain of Sables signed this result off/)).toBeOnTheScreen();
    expect(server.applied).toEqual([]);
    await press('Correct anyway');
    expect(kinds(server.applied)).toEqual(['event', 'finish']);
    expect(screen.queryByText(/signed this result off/)).toBeNull();
  });

  it('so do the lineups', async () => {
    const server = finished();
    await start('/lineups');
    await press(/Phiri.*On the bench/);
    await press('Save lineups');
    expect(text(/^Referee signed this result off/)).toBeOnTheScreen();
    expect(server.applied).toEqual([]);
    await press('Correct anyway');
    expect(kinds(server.applied)).toEqual(['lineup', 'finish']);
  });

  it('refuses a correction with which the match could not be finished', async () => {
    const server = basketball(ended(4, 10));
    log(server, 'twoPointer', 'h4', 1, 2);
    log(server, 'freeThrow', 'h4', 1, 3);
    log(server, 'twoPointer', 'a6', 2, 12);
    server.apply({ kind: 'finish', opId: 'f', at: 0 });
    server.applied.length = 0;
    await start('/live', BASKETBALL);
    await press(/^Edit: Free Throw/);
    await press('Remove');
    await press('Yes, remove it');
    expect(alerts().join()).toMatch(
      /^Nothing was changed, because the match could not be finished with it. This sport does not/,
    );
    expect(server.applied).toEqual([]);
    expect(await pending(BASKETBALL.id)).toEqual([]);
  });

  it('follows with the finish once the last of two mistakes is corrected', async () => {
    const server = basketball(ended(4, 10));
    log(server, 'twoPointer', 'h4', 1, 2);
    server.apply({ kind: 'finish', opId: 'f', at: 0 });
    // Another phone brought these after the end.
    log(server, 'freeThrow', 'a6', 2, 12);
    log(server, 'freeThrow', 'a6', 2, 13);
    log(server, 'foul', 'h4', 2, 14);
    server.applied.length = 0;
    await start('/report', BASKETBALL);
    expect(alerts().join()).toMatch(/^The actions were changed after the end/);
    await press('Correct this match');
    await press(/^Edit: Foul/);
    await press('Remove');
    await press('Yes, remove it');
    expect(kinds(server.applied)).toEqual(['void']);
    await press(/^Edit: Free Throw, 6 Zhou, 13/);
    await press('Remove');
    await press('Yes, remove it');
    expect(kinds(server.applied)).toEqual(['void', 'void', 'finish']);
  });

  it('a lineup brings no finish where another phone runs the clock', async () => {
    const server = finished(false);
    server.applied.length = 0;
    server.give('Tendai', 'clock');
    await start('/lineups');
    await press(/Phiri.*On the bench/);
    await press('Save lineups');
    expect(kinds(server.applied)).toEqual(['lineup']);
  });

  it('a correction of a typed result brings no finish', async () => {
    const server = played();
    server.typeResult(3, 2);
    server.applied.length = 0;
    await start();
    await press(/^Edit: Goal, 9 Banda/);
    await press('Remove');
    await press('Yes, remove it');
    expect(kinds(server.applied)).toEqual(['void']);
  });
});

/** What was in the picture when it was taken. */
let shown = '';
async function share(anyway = false): Promise<void> {
  shown = '';
  let taken = () => {};
  camera.busy = new Promise((resolve) => (taken = resolve));
  await press('Share result picture');
  if (anyway) await press('Share anyway');
  await advance(200);
  const card = picture();
  shown = card ? textOf(card as never) : '';
  await act(async () => taken());
  await advance(100);
}

const CREST = '/media/0b0f4c1e-1111-4222-8333-444455556666.webp';
const CARD: ResultCardData = {
  competition: 'League Cup · Premier',
  home: { name: 'Dynamos', logoUrl: null },
  away: { name: 'CAPS', logoUrl: null },
  homeScore: 2,
  awayScore: 1,
  date: '23 December 2026',
  venue: 'Rufaro',
  scoringTimes: { home: ["12'", "80'"], away: ["45+2'"] },
};

const card = (data: ResultCardData) =>
  render(
    <I18nProvider initial="en" onChoice={async () => {}}>
      <ResultCard card={data} note={null} />
    </I18nProvider>,
  );

describe('the result picture', () => {
  it("the result picture shows no player's name", async () => {
    const server = finished();
    await start('/report');
    await share();
    expect(shown).toMatch(/Dynamos/);
    // The times of each team are under its name.
    expect(shown).toMatch(/Dynamos.*12'.*80'.*CAPS.*45\+2'/);
    expect(shown).toMatch(/23 December 2026/);
    expect(shown).toMatch(/Rufaro/);
    const { home, away } = server.pack.squads;
    for (const { name } of [...home, ...away]) expect(shown).not.toContain(name);
    expect(shown).not.toContain('Tariro');
  });

  it('has no field that could hold one', () => {
    // @ts-expect-error A player's name must never get in.
    const named: ResultCardData = { ...CARD, scorers: ['Banda'] };
    expect(named).toBeTruthy();
  });

  it('is exactly 1080 by 1350 on every phone, and deleted after sharing', async () => {
    finished();
    await start('/report');
    const os = Platform.OS;
    for (const [system, density] of [
      ['ios', 3],
      ['ios', 2],
      ['android', 2.625],
    ] as const) {
      jest.spyOn(PixelRatio, 'get').mockReturnValue(density);
      Platform.OS = system;
      await share();
      await advance(600);
      const { width = 0, height = 0, format } = camera.asked.at(-1) ?? {};
      // iOS counts in points, Android in pixels.
      const scale = system === 'ios' ? density : 1;
      expect([width * scale, height * scale, format]).toEqual([1080, 1350, 'png']);
    }
    Platform.OS = os;
    jest.mocked(PixelRatio.get).mockRestore();
    expect(shareSheet.shared).toHaveLength(3);
    expect(shareSheet.shared.every((s) => s.exists && s.uri.startsWith('file:///'))).toBe(true);
    expect(camera.files.size).toBe(0);
    expect(picture()).toBeNull();
  });

  it('does not follow the size of text on the phone', async () => {
    await card(CARD);
    const texts = screen.container.queryAll((e) => e.type === 'Text');
    expect(texts.length).toBeGreaterThan(5);
    for (const { props } of texts) expect(props.allowFontScaling).toBe(false);
  });

  it('the picture works without logos and with names of 40 characters', async () => {
    const long = 'Zimbabwe Saints Football Academy Juniors';
    expect(long).toHaveLength(40);
    await card({ ...CARD, home: { name: long, logoUrl: null } });
    expect(screen.getByText('ZS', { includeHiddenElements: true })).toBeTruthy();
    const size = (name: string) =>
      Object.assign({}, ...[screen.getByText(name).props.style].flat(3)).fontSize as number;
    const name = screen.getByText(long);
    expect(name.props).toMatchObject({ numberOfLines: 2, ellipsizeMode: 'tail' });
    expect(size(long)).toBeLessThan(size('CAPS'));
  });

  it('waits for the logos, and draws letters for one that is slow or missing', async () => {
    const server = finished();
    server.pack.fixture = {
      ...server.pack.fixture,
      home: { ...server.pack.fixture.home, logoUrl: CREST },
      away: { ...server.pack.fixture.away, logoUrl: CREST.replace('0b0f', '1b0f') },
    };
    await start('/report');
    await press('Share result picture');
    expect(camera.asked).toEqual([]);
    const drawn = () => within(picture() as never);
    const images = () =>
      (picture() as never as typeof screen.container).queryAll((e) => e.type === 'Image');
    const [home, away] = images();
    if (!home || !away) throw new Error('no logos');
    await fireEvent(home, 'load');
    await advance(100);
    expect(camera.asked).toEqual([]);
    expect(drawn().queryByText('D', { includeHiddenElements: true })).toBeNull();
    let taken = () => {};
    camera.busy = new Promise((resolve) => (taken = resolve));
    // The other never comes.
    await advance(LOGO_MS);
    await advance(100);
    expect(camera.asked).toHaveLength(1);
    expect(drawn().getByText('C', { includeHiddenElements: true })).toBeTruthy();
    await act(async () => taken());
    await advance(100);
    // Without a connection it fails at once, and nothing waits.
    await advance(600);
    await press('Share result picture');
    for (const image of images()) await fireEvent(image, 'error');
    await advance(100);
    expect(shareSheet.shared).toHaveLength(2);
  });

  it('has the date where the match was played, and no scoring times in basketball', async () => {
    const late = { ...BASKETBALL, kickoffAt: '2026-12-22T22:30:00.000Z' };
    const server = basketball(ended(4, 10));
    server.pack.fixture = late;
    log(server, 'twoPointer', 'h4', 1, 2);
    server.apply({ kind: 'finish', opId: 'f', at: 0 });
    await start('/report', BASKETBALL);
    await share();
    expect(shown).toMatch(/23 December 2026/);
    expect(shown).not.toMatch(/\d'/);
  });

  it('is not offered before the match is finished', async () => {
    for (const state of [running(20), { ...FULL, status: 'ABANDONED' as const }]) {
      played(state);
      await start('/report');
      expect(screen.queryByRole('button', { name: 'Share result picture' })).toBeNull();
      await screen.unmount();
    }
  });

  it('says itself that a result is not official yet, after a question', async () => {
    played();
    await start();
    network.down = true;
    await press('Finish match');
    await press('Yes, finish');
    await press('Share result picture');
    expect(camera.asked).toEqual([]);
    expect(text(/^This is not the official result/)).toBeOnTheScreen();
    await press('Cancel');
    await share(true);
    expect(shown).toMatch(/Not official yet/);
    expect(shareSheet.shared).toHaveLength(1);
    expect(screen.queryByText(/^This is not the official result/)).toBeNull();
    network.down = false;
    await advance(15_000);
    await share();
    expect(shown).toMatch(/Dynamos/);
    expect(shown).not.toMatch(/Not official/);
  });

  it('a double tap shares once and keeps showing that it works', async () => {
    finished();
    await start('/report');
    let taken = () => {};
    camera.busy = new Promise((resolve) => (taken = resolve));
    await twice('Share result picture');
    await advance(200);
    expect(button('Share result picture').props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => taken());
    await advance(100);
    expect(shareSheet.shared).toHaveLength(1);
    expect(button('Share result picture').props.accessibilityState).not.toMatchObject({
      busy: true,
    });
  });

  it('can be closed and shared again when the share sheet never answers', async () => {
    played();
    await start();
    network.down = true;
    await press('Finish match');
    await press('Yes, finish');
    let close = () => {};
    shareSheet.open = new Promise((resolve) => (close = resolve));
    await share(true);
    expect(shareSheet.shared).toHaveLength(1);
    await press('Cancel');
    expect(screen.queryByText(/^This is not the official result/)).toBeNull();
    await share(true);
    expect(shareSheet.shared).toHaveLength(2);
    // The first answers after all: that is not about the question on screen.
    await press('Cancel');
    await press('Share result picture');
    await act(async () => close());
    await advance(100);
    expect(text(/^This is not the official result/)).toBeOnTheScreen();
  });

  it('a picture that was left behind is deleted when the app starts', async () => {
    finished();
    await start('/report');
    shareSheet.open = new Promise(() => {});
    await share();
    expect(camera.files.size).toBe(1);
    await screen.unmount();
    await open('/report');
    expect(camera.files.size).toBe(0);
  });

  it('says how many times did not fit', async () => {
    const times = Array.from({ length: 30 }, (_, i) => `${i + 10}'`);
    await card({ ...CARD, scoringTimes: { home: times, away: ["45+2'"] } });
    const line = text(/^10'/).props.children as string;
    const [, more = ''] = /\+(\d+) more$/.exec(line) ?? [];
    expect(line.length).toBeLessThanOrEqual(80);
    expect(line.match(/'/g)).toHaveLength(30 - Number(more));
    expect(text("45+2'")).toBeOnTheScreen();
  });

  it('says so when it cannot be shared, and tries again', async () => {
    finished();
    await start('/report');
    shareSheet.available = false;
    await share();
    expect(alerts().join()).toMatch(/^The picture could not be shared/);
    shareSheet.available = true;
    camera.fail = true;
    await press('Try again');
    await advance(100);
    expect(alerts().join()).toMatch(/^The picture could not be shared/);
    camera.fail = false;
    shareSheet.fail = true;
    await press('Try again');
    await advance(100);
    expect(alerts().join()).toMatch(/^The picture could not be shared/);
    expect(camera.files.size).toBe(0);
    shareSheet.fail = false;
    await press('Try again');
    await advance(100);
    expect(alerts()).toEqual([]);
    expect(shareSheet.shared.at(-1)?.exists).toBe(true);
  });
});
