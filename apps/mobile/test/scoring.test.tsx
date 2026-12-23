import { project } from '@ss/scoring';
import type { ScoringOp, ScoringState } from '@ss/sdk';
import { football as definition } from '@ss/sports';
import { impactAsync } from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { AccessibilityInfo, Dimensions } from 'react-native';
import { boot } from '@/boot';
import { appState, disk, network } from './fakes';
import { fixture, matchServer, org, serve } from './server';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const MINUTE = 60_000;
const FOOTBALL = fixture('f1', 'Dynamos', 'CAPS', '2026-12-23T12:00:00.000Z');
const NETBALL = fixture('n1', 'Queens', 'Stars', '2026-12-23T12:00:00.000Z', { sport: 'netball' });
const RUGBY = fixture('r1', 'Sables', 'Goshawks', '2026-12-23T12:00:00.000Z', { sport: 'rugby' });
const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';

const football = (state: Partial<ScoringState> = {}, of = FOOTBALL) => {
  const server = matchServer(
    of,
    {
      starters: [
        [1, 'Zuva', 'GK'],
        [7, 'Moyo'],
        [9, 'Banda', 'FWD'],
      ],
      bench: [
        [10, 'Dube'],
        [11, 'Phiri'],
      ],
    },
    {
      starters: [
        [1, 'Ncube', 'GK'],
        [4, 'Sibanda'],
      ],
      bench: [[5, 'Khumalo']],
    },
  );
  Object.assign(server.state, state);
  return server;
};
const BIBS = ['GS', 'GA', 'WA', 'C', 'WD', 'GD', 'GK'];
const netball = (state: Partial<ScoringState> = {}) => {
  const team = (name: string) => ({
    starters: BIBS.map((bib, i): [number, string, string] => [i + 1, `${name} ${bib}`, bib]),
    bench: [[8, `${name} Sub`] as [number, string]],
  });
  const server = matchServer(NETBALL, team('Q'), team('S'));
  Object.assign(server.state, state);
  return server;
};
/** Twelve minutes into the first period, by a clock that runs. */
const running = (minutes = 12): Partial<ScoringState> => ({
  status: 'LIVE',
  period: 1,
  running: true,
  elapsedMs: 0,
  anchorAt: new Date(NOW.getTime() - minutes * MINUTE).toISOString(),
});

async function signedIn(): Promise<void> {
  const { session } = await boot();
  await session.signIn('rudo@example.com', 'correct horse');
  network.requests.length = 0;
}
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
async function open(page: '' | '/live' | '/lineups' = '/live', of = FOOTBALL): Promise<void> {
  await renderRouter('./app', { initialUrl: `/scoring/o1/${of.id}${page}` });
  await advance(100);
}
async function start(page: '' | '/live' | '/lineups' = '/live', of = FOOTBALL): Promise<void> {
  await signedIn();
  await open(page, of);
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** A person reads the next question before answering it. */
const READ_MS = 420;
async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(button(name));
  await advance(READ_MS);
}
/** Two taps in the same moment, before the screen can change. */
async function twice(name: string | RegExp): Promise<void> {
  const { props } = button(name);
  await act(async () => {
    props.onClick?.({ stopPropagation() {}, persist() {} });
    props.onClick?.({ stopPropagation() {}, persist() {} });
  });
  await advance(READ_MS);
}
async function goal(action = 'Dynamos: Goal', player: string | RegExp = /^9 Banda/): Promise<void> {
  await press(action);
  await press(player);
  if (screen.queryByRole('button', { name: 'No assist' })) await press('No assist');
  await advance(600);
}
/** The players that the question on screen offers. */
const offered = () =>
  screen
    .getAllByRole('button')
    .map((b) => String(b.props.accessibilityLabel))
    .filter((label) => /^\d/.test(label));
const pending = async (id = FOOTBALL.id): Promise<ScoringOp[]> => (await boot()).store.pending(id);
const events = (ops: ScoringOp[]) => ops.flatMap((op) => (op.kind === 'event' ? [op] : []));
const clocks = (ops: ScoringOp[]) => ops.flatMap((op) => (op.kind === 'clock' ? [op] : []));
const score = (text: string) => screen.getByLabelText(text);
const offline = () => {
  network.down = true;
  network.state = { isConnected: false, isInternetReachable: false };
};
const alerts = () =>
  screen.queryAllByRole('alert').map((a) => within(a).getByText(/./).props.children as string);
const clockText = () => screen.getByTestId('clock').props.children as string;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL, NETBALL, RUGBY] });
});

describe('logging an action', () => {
  it('a goal is on screen and in the database before any request is made', async () => {
    football(running());
    await start();
    let kept = '';
    // It never answers.
    network.on(SYNC, () => {
      kept = disk.dump();
      return new Promise(() => {});
    });
    await press('Dynamos: Goal');
    await press(/^9 Banda/);
    expect(kept).toMatch(/"op_id".*goal.*h9/);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(screen.getByText('Saved on this phone · 1 to send')).toBeOnTheScreen();
    expect(impactAsync).toHaveBeenCalledTimes(1);
  });

  it('the time of a goal is when the action was tapped, not when the player was chosen', async () => {
    football(running());
    offline();
    network.down = false;
    await start();
    network.down = true;
    const tapped = Date.now();
    await fireEvent.press(button('Dynamos: Goal'));
    await advance(75_000);
    await press(/^9 Banda/);
    const [op] = events(await pending());
    expect(op).toMatchObject({
      type: 'goal',
      teamId: FOOTBALL.home.id,
      playerId: 'h9',
      period: 1,
      clockMs: tapped - NOW.getTime() + 12 * MINUTE,
      at: tapped,
    });
  });

  it('uses the stopped time while the clock is paused, and the last one after a period', async () => {
    football({ status: 'LIVE', period: 1, periodEnded: true, elapsedMs: 47 * MINUTE });
    await start();
    network.down = true;
    await advance(5 * MINUTE);
    await goal();
    expect(events(await pending())[0]).toMatchObject({ period: 1, clockMs: 47 * MINUTE });
    expect(button(/^Edit: Goal, 9 Banda, 45\+3'/)).toBeOnTheScreen();
  });

  it('waits for the first period, and says so', async () => {
    const server = football();
    await start();
    expect(button('Dynamos: Goal')).toBeDisabled();
    expect(screen.getByText(/^Start the match first/)).toBeOnTheScreen();
    await press('Start the match');
    expect(button('Dynamos: Goal')).toBeEnabled();
    expect(server.applied).toMatchObject([
      { kind: 'clock', period: 1, running: true, periodEnded: false, elapsedMs: 0 },
    ]);
  });

  it('has a button for every action of the sport and each team', async () => {
    football(running());
    await start();
    for (const team of ['Dynamos', 'CAPS']) {
      for (const action of [
        'Goal',
        'Own Goal',
        'Penalty Miss',
        'Yellow Card',
        'Red Card',
        'Save',
        'Substitution',
      ]) {
        expect(button(`${team}: ${action}`)).toBeEnabled();
      }
    }
  });

  it('players who are off or sent off are not offered', async () => {
    football(running());
    await start();
    await press('Dynamos: Substitution');
    expect(screen.getByText('Who goes off?')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^10 Dube/ })).toBeNull();
    await press(/^7 Moyo/);
    expect(screen.getByText('Who comes on for 7 Moyo?')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^9 Banda/ })).toBeNull();
    await press(/^10 Dube/);
    await advance(600);
    await goal('Dynamos: Red Card');
    await press('Dynamos: Goal');
    expect(offered()).toEqual(['1 Zuva, Goalkeeper', '10 Dube']);
    await press('Cancel');
    // Who was sent off cannot come on either.
    await press('Dynamos: Substitution');
    await press(/^10 Dube/);
    expect(screen.queryByRole('button', { name: /^9 Banda/ })).toBeNull();
    expect(button(/^11 Phiri/)).toBeOnTheScreen();
  });

  it('netball offers only GS and GA for a goal', async () => {
    netball(running(5));
    await start('/live', NETBALL);
    await press('Queens: Goal');
    expect(offered()).toEqual(['1 Q GS, Goal Shooter', '2 Q GA, Goal Attack']);
  });

  it('a change of position asks for the player and the new position, which counts at once', async () => {
    netball(running(5));
    await start('/live', NETBALL);
    network.down = true;
    await press('Queens: Position change');
    await press(/^3 Q WA/);
    await press(/^Goal Attack/);
    await advance(600);
    expect(events(await pending(NETBALL.id))[0]).toMatchObject({ playerId: 'h3', position: 'GA' });
    await press('Queens: Goal');
    expect(button('3 Q WA, Goal Attack')).toBeOnTheScreen();
  });

  it('an own goal counts for the other team, and the question says so', async () => {
    football(running());
    await start();
    await press('Dynamos: Own Goal');
    expect(screen.getByText('It counts for CAPS.')).toBeOnTheScreen();
    await press(/^7 Moyo/);
    expect(score('Dynamos 0, CAPS 1')).toBeOnTheScreen();
  });

  it('an action without a player needs one tap', async () => {
    const server = football(running(), RUGBY);
    await start('/live', RUGBY);
    await twice('Sables: Penalty Try');
    expect(score('Sables 7, Goshawks 0')).toBeOnTheScreen();
    const [op] = events(server.applied);
    expect(op).toMatchObject({ type: 'penaltyTry' });
    expect(op).not.toHaveProperty('playerId');
    expect(events(server.applied)).toHaveLength(1);
  });

  it('says where to go when nobody can be chosen', async () => {
    const server = football(running());
    server.state.lineups.home = [];
    await start();
    await press('Dynamos: Goal');
    expect(screen.getByText(/^Nobody of Dynamos is on the field/)).toBeOnTheScreen();
    await press('Lineups');
    expect(screen.getByText(/^The match has started/)).toBeOnTheScreen();
  });

  it('a card can be given to the bench, marked as such after those on the field', async () => {
    const server = football(running());
    await start();
    await press('Dynamos: Goal');
    expect(offered()).toEqual(['1 Zuva, Goalkeeper', '7 Moyo', '9 Banda, Forward']);
    await press('Cancel');
    await press('Dynamos: Red Card');
    expect(offered()).toEqual([
      '1 Zuva, Goalkeeper',
      '7 Moyo',
      '9 Banda, Forward',
      '10 Dube, On the bench',
      '11 Phiri, On the bench',
    ]);
    await press(/^10 Dube/);
    expect(events(server.applied)).toMatchObject([{ type: 'redCard', playerId: 'h10' }]);
    await advance(600);
    // Neither comes on nor gets another card.
    await press('Dynamos: Substitution');
    await press(/^7 Moyo/);
    expect(offered()).toEqual([expect.stringMatching(/^11 Phiri/)]);
    await press('Cancel');
    await press('Dynamos: Yellow Card');
    expect(offered().join()).not.toMatch(/Dube/);
  });

  it('right after a goal asks for the assist, when the goal is already saved', async () => {
    football(running());
    await start();
    network.down = true;
    await press('Dynamos: Goal');
    await press(/^9 Banda/);
    expect(await pending()).toHaveLength(1);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(screen.getByText('Assist by…')).toBeOnTheScreen();
    expect(offered()).toEqual(['1 Zuva, Goalkeeper', '7 Moyo']);
    await press(/^7 Moyo/);
    expect((await pending()).map((op) => op.kind)).toEqual(['event', 'void', 'event']);
    expect(button(/^Undo: Goal, 9 Banda, 13', assist: 7 Moyo/)).toBeOnTheScreen();
    expect(screen.queryByText('Assist by…')).toBeNull();
    // Undone in the meantime, the goal does not come back with its assist.
    await advance(600);
    await press('CAPS: Goal');
    await press(/^4 Sibanda/);
    await (
      await boot()
    ).store.add('u1', FOOTBALL.id, {
      kind: 'void',
      eventOpId: events(await pending()).at(-1)?.opId,
    });
    await press(/^1 Ncube/);
    expect(screen.getByText(/^Someone removed this action/)).toBeOnTheScreen();
    await press('Close');
    expect(await pending()).toHaveLength(5);
    // Without one, nothing more is logged.
    await advance(600);
    await goal();
    expect(await pending()).toHaveLength(6);
  });

  it('a slow save closes only its own question', async () => {
    football(running());
    await start();
    network.down = true;
    let written = () => {};
    disk.busy = new Promise((resolve) => (written = resolve));
    await press('Dynamos: Yellow Card');
    await press(/^9 Banda/);
    await press('Cancel');
    await press('CAPS: Yellow Card');
    await act(async () => written());
    await advance(20);
    expect(button(/^Undo: Yellow Card, 9 Banda/)).toBeOnTheScreen();
    expect(button(/^4 Sibanda/)).toBeOnTheScreen();
  });

  it('an assist is an optional third tap, saved together with the goal', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    await press('Add assist');
    expect(screen.queryByRole('button', { name: /^9 Banda/ })).toBeNull();
    await press(/^7 Moyo/);
    const ops = await pending();
    const [first, second] = events(ops);
    expect(ops.map((op) => op.kind)).toEqual(['event', 'void', 'event']);
    expect(second).toMatchObject({
      playerId: 'h9',
      secondaryPlayerId: 'h7',
      clockMs: first?.clockMs,
    });
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Add assist' })).toBeNull();
  });
});

it('the questions about an action follow each other in one panel', async () => {
  // iOS does not reliably show a second one while the first goes away.
  const panel = () => screen.container.queryAll((element) => element.type === 'Modal');
  football(running());
  await start();
  await press('Dynamos: Substitution');
  const [first] = panel();
  await press(/^7 Moyo/);
  expect(screen.getByText('Who comes on for 7 Moyo?')).toBeOnTheScreen();
  expect(panel()).toHaveLength(1);
  expect(panel()[0] === first).toBe(true);
  await press(/^10 Dube/);
  await press(/^Edit: Substitution/);
  const [second] = panel();
  await press(/^Player: 7 Moyo/);
  expect(panel()[0] === second).toBe(true);
  // The back button goes back to the correction first.
  if (second) await fireEvent(second, 'requestClose');
  expect(button('Save changes')).toBeOnTheScreen();
  expect(panel()[0] === second).toBe(true);
});

describe('taps', () => {
  it('a double tap logs one goal', async () => {
    const server = football(running());
    await start();
    await twice('Dynamos: Goal');
    await twice(/^9 Banda/);
    expect(events(server.applied)).toHaveLength(1);
    await fireEvent.press(button('No assist'));
    // The last of a series of taps falls on the button below.
    await fireEvent.press(button('Dynamos: Goal'));
    expect(screen.queryByRole('button', { name: /^9 Banda/ })).toBeNull();
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
  });

  it('a double tap does not answer the next question', async () => {
    const server = football(running());
    await start();
    const tap = async (name: string | RegExp, after: number) => {
      await advance(after);
      await fireEvent.press(button(name));
    };
    await tap('Dynamos: Substitution', 0);
    await tap(/^7 Moyo/, 150);
    expect(screen.getByText('Who goes off?')).toBeOnTheScreen();
    await tap(/^7 Moyo/, 260);
    await tap(/^10 Dube/, 150);
    await advance(20);
    expect(events(server.applied)).toEqual([]);
    await tap(/^10 Dube/, 240);
    await advance(20);
    expect(events(server.applied)).toMatchObject([{ playerId: 'h7', secondaryPlayerId: 'h10' }]);
    // Any question, not only about players.
    await tap('End 1st half', 600);
    await tap('Yes, end it', 150);
    await advance(20);
    expect(clocks(server.applied)).toEqual([]);
    await tap('Yes, end it', 240);
    await advance(20);
    expect(clocks(server.applied)).toHaveLength(1);
  });

  it('a second tap before the question shows does not change the time', async () => {
    football(running());
    await start();
    network.down = true;
    const { props } = button('Dynamos: Goal');
    const tapped = Date.now();
    await act(async () => {
      props.onClick?.({ stopPropagation() {}, persist() {} });
      jest.setSystemTime(tapped + 400);
      props.onClick?.({ stopPropagation() {}, persist() {} });
    });
    await advance(READ_MS);
    await press(/^9 Banda/);
    expect(events(await pending())).toMatchObject([{ at: tapped }]);
  });

  it('two quick goals by different players both count', async () => {
    const server = football(running());
    await start();
    await press('Dynamos: Goal');
    await press(/^9 Banda/);
    await press('No assist');
    await press('Dynamos: Goal');
    await press(/^7 Moyo/);
    await press('No assist');
    expect(events(server.applied).map((e) => e.playerId)).toEqual(['h9', 'h7']);
    // And the other team at once.
    await press('CAPS: Goal');
    await press(/^4 Sibanda/);
    expect(score('Dynamos 2, CAPS 1')).toBeOnTheScreen();
  });

  it('a double tap on the clock does not stop it again', async () => {
    const server = football();
    await start();
    await twice('Start the match');
    await fireEvent.press(button('Pause'));
    await advance(20);
    expect(clocks(server.applied)).toMatchObject([{ running: true }]);
  });
});

describe('undo', () => {
  it('undo twice removes the last two actions', async () => {
    const server = football(running());
    await start();
    await goal();
    await goal('CAPS: Goal', /^4 Sibanda/);
    await goal('Dynamos: Yellow Card', /^7 Moyo/);
    await press('Pause');
    await advance(600);
    expect(button(/^Undo: Yellow Card, 7 Moyo/)).toBeOnTheScreen();
    await press(/^Undo/);
    expect(screen.getByText(/^Undone: Yellow Card, 7 Moyo, 13'/)).toBeOnTheScreen();
    await advance(600);
    await press(/^Undo/);
    expect(screen.getByText(/^Undone: Goal, 4 Sibanda, 13'/)).toBeOnTheScreen();
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    // The clock is still paused.
    expect(button('Continue')).toBeOnTheScreen();
    expect(server.state.events.map((e) => e.voided)).toEqual([false, true, true]);
  });

  it('a double tap undoes one', async () => {
    football(running());
    await start();
    await goal();
    await goal();
    await twice(/^Undo/);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
  });

  it('of something unsent is an operation of its own', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    await press(/^Undo/);
    const [event, undo] = await pending();
    expect(undo).toMatchObject({ kind: 'void', eventOpId: event?.opId });
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('takes the last one logged, also when the clock was set back since', async () => {
    football(running(30));
    await start();
    await goal();
    await setClock('20', '00');
    await goal('CAPS: Goal', /^4 Sibanda/);
    expect(button(/^Undo: Goal, 4 Sibanda/)).toBeOnTheScreen();
  });
});

async function setClock(minutes: string, seconds: string): Promise<void> {
  await press('Set clock');
  await fireEvent.changeText(screen.getByLabelText('Minutes'), minutes);
  await fireEvent.changeText(screen.getByLabelText('Seconds'), seconds);
  await press('Use this time');
  await press(/^Yes, set it/);
  await advance(600);
}

describe('editing', () => {
  const row = /^Edit: Goal, 9 Banda/;

  it('editing the scorer keeps the minute', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    await advance(10 * MINUTE);
    await press(row);
    await press(/^Player: 9 Banda/);
    await press(/^7 Moyo/);
    await press('Save changes');
    const ops = await pending();
    const [before, after] = events(ops);
    expect(ops.map((op) => op.kind)).toEqual(['event', 'void', 'event']);
    expect(after).toMatchObject({ playerId: 'h7', period: 1, clockMs: before?.clockMs });
    expect(button(/^Edit: Goal, 7 Moyo, 13'/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: row })).toBeNull();
  });

  it('saves both parts of a correction or neither', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    await press(row);
    await press(/^Player: 9 Banda/);
    await press(/^7 Moyo/);
    disk.broken = /INSERT INTO ops.*h7/;
    await press('Save changes');
    expect(alerts()[0]).toMatch(/^This phone could not save that/);
    expect(await pending()).toHaveLength(1);
    disk.broken = null;
    await press('Save changes');
    expect(await pending()).toHaveLength(3);
    expect(alerts()).toEqual([]);
  });

  it('changes the minute, also into stoppage time, but not to one that is not played yet', async () => {
    football(running(60));
    await start();
    network.down = true;
    await goal();
    await press(row);
    await fireEvent.changeText(screen.getByLabelText('Minute'), '80');
    await fireEvent.changeText(screen.getByLabelText('Added time'), '');
    await press('Save changes');
    expect(screen.getByText(/^That minute has not been played/)).toBeOnTheScreen();
    // The half could last this long, but it is only in its 61st minute.
    await fireEvent.changeText(screen.getByLabelText('Minute'), '45');
    await fireEvent.changeText(screen.getByLabelText('Added time'), '20');
    await press('Save changes');
    expect(screen.getByText(/^That minute has not been played/)).toBeOnTheScreen();
    expect(await pending()).toHaveLength(1);
    await fireEvent.changeText(screen.getByLabelText('Added time'), '2');
    await press('Save changes');
    expect(events(await pending())[1]).toMatchObject({ period: 1, clockMs: 46 * MINUTE });
  });

  it('changes the type, and asks for what the new one needs', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    await press(row);
    await press(/^Action: Goal/);
    await press('Substitution');
    await press('Save changes');
    expect(screen.getByText('Choose who comes on.')).toBeOnTheScreen();
    await press(/^Comes on/);
    await press(/^10 Dube/);
    await press('Save changes');
    expect(events(await pending())[1]).toMatchObject({
      type: 'substitution',
      playerId: 'h9',
      secondaryPlayerId: 'h10',
    });
    expect(score('Dynamos 0, CAPS 0')).toBeOnTheScreen();
  });

  it('offers who was on the field at the time, not who is now', async () => {
    football(running());
    await start();
    await goal();
    await press('Dynamos: Substitution');
    await press(/^7 Moyo/);
    await press(/^10 Dube/);
    await press(row);
    await press(/^Player: 9 Banda/);
    expect(button(/^7 Moyo/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^10 Dube/ })).toBeNull();
  });

  const LOGGED = { kind: 'event' as const, at: 0, period: 1, teamId: FOOTBALL.home.id };

  it('stops when the action was removed meanwhile, on screen or only on the phone', async () => {
    const server = football(running());
    const open_ = async () => {
      server.apply({ ...LOGGED, opId: 'web1', type: 'goal', playerId: 'h9', clockMs: MINUTE });
      await start();
      await press(/^Edit: Goal, 9 Banda/);
      await press(/^Player: 9 Banda/);
      await press(/^7 Moyo/);
      for (const event of server.state.events) event.voided = true;
      server.state.revision += 1;
    };
    await open_();
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await advance(420);
    expect(screen.getByText(/^Someone removed this action/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    await press('Close');
    await screen.unmount();

    server.state.events.length = 0;
    await open_();
    // The phone has it, but no screen has read it yet.
    const { store } = await boot();
    const times = { sentAt: Date.now(), receivedAt: Date.now() };
    await store.savePack('u1', 'o1', server.answer(), times);
    await press('Save changes');
    expect(screen.getByText(/^Someone removed this action/)).toBeOnTheScreen();
    expect(await pending()).toEqual([]);
    expect(server.applied.map((op) => op.opId)).toEqual(['web1', 'web1']);
  });

  it('checks both players again at the new minute', async () => {
    const server = football(running(40));
    const sub = { ...LOGGED, type: 'substitution' };
    const at = (minutes: number) => ({ clockMs: minutes * MINUTE });
    server.apply({ ...sub, opId: 's1', playerId: 'h7', secondaryPlayerId: 'h10', ...at(20) });
    server.apply({ ...LOGGED, opId: 'g1', type: 'goal', playerId: 'h10', ...at(25) });
    server.apply({ ...sub, opId: 's2', playerId: 'h9', secondaryPlayerId: 'h7', ...at(30) });
    const before = server.applied.length;
    await start();
    await press(/^Edit: Goal, 10 Dube/);
    await fireEvent.changeText(screen.getByLabelText('Minute'), '10');
    await press('Save changes');
    expect(alerts()[0]).toMatch(/^10 Dube could not do this in that minute/);
    expect(server.applied).toHaveLength(before);
    await press('Cancel');
    await press(/^Edit: Substitution, 9 Banda/);
    await fireEvent.changeText(screen.getByLabelText('Minute'), '10');
    await press('Save changes');
    expect(alerts()[0]).toMatch(/^7 Moyo could not come on in that minute/);
    expect(server.applied).toHaveLength(before);
    await fireEvent.changeText(screen.getByLabelText('Minute'), '29');
    await press('Save changes');
    expect(server.applied).toHaveLength(before + 2);
  });

  it('offers the bench for a card', async () => {
    const server = football(running());
    server.apply({ ...LOGGED, opId: 'y1', type: 'yellowCard', playerId: 'h9', clockMs: MINUTE });
    await start();
    await press(/^Edit: Yellow Card/);
    await press(/^Player: 9 Banda/);
    await press('10 Dube, On the bench');
    await press('Save changes');
    expect(server.state.events.at(-1)).toMatchObject({ type: 'yellowCard', playerId: 'h10' });
  });

  it('removes an older action after a question, and logs nothing when nothing changed', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    await goal('CAPS: Goal', /^4 Sibanda/);
    await press(row);
    await press('Save changes');
    expect(await pending()).toHaveLength(2);
    await press(row);
    await press('Remove');
    await press('Yes, remove it');
    expect(score('Dynamos 0, CAPS 1')).toBeOnTheScreen();
  });
});

describe('the clock', () => {
  it('goes from the start to the second half, with one question at the end of a period', async () => {
    const server = football();
    await start();
    await press('Start the match');
    await advance(10 * MINUTE);
    await press('Pause');
    await advance(3 * MINUTE);
    expect(clockText()).toMatch(/^10:0/);
    await press('Continue');
    await advance(MINUTE);
    const whistle = Date.now();
    await press('End 1st half');
    await advance(8000);
    await press('Yes, end it');
    const ended = clocks(server.applied).at(-1);
    expect(ended).toMatchObject({ period: 1, running: false, periodEnded: true, at: whistle });
    expect(ended?.elapsedMs).toBeLessThan(11 * MINUTE + 2000);
    expect(screen.getByText('1st half ended')).toBeOnTheScreen();
    // A second tap on "Yes" must not start the next half.
    await fireEvent.press(button('Start 2nd half'));
    expect(screen.getByText('1st half ended')).toBeOnTheScreen();
    await advance(600);
    await press('Start 2nd half');
    expect(clockText()).toBe('45:00');
    expect(clocks(server.applied).at(-1)).toMatchObject({ period: 2, running: true, elapsedMs: 0 });
    await advance(600);
    await press('End 2nd half');
    await press('Yes, end it');
    expect(button('Start extra time')).toBeOnTheScreen();
  });

  it('is right after the app was closed in the middle of a half', async () => {
    football();
    await start();
    network.down = true;
    await press('Start the match');
    await goal();
    await screen.unmount();
    jest.setSystemTime(Date.now() + 20 * MINUTE);
    await open();
    expect(clockText()).toMatch(/^20:/);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    await advance(5000);
    expect(clockText()).toMatch(/^20:0[5-9]/);
  });

  it('comes from the time, not from counting', async () => {
    football(running());
    await start();
    // The phone slept: no tick for half an hour.
    jest.setSystemTime(NOW.getTime() + 30 * MINUTE);
    await advance(250);
    expect(clockText()).toBe('42:00');
  });

  it('counts down in netball', async () => {
    netball(running(5));
    await start('/live', NETBALL);
    expect(clockText()).toMatch(/^(10:00|09:5\d)$/);
    expect(button('End Quarter 1')).toBeOnTheScreen();
  });

  it('can be set after a question, and goes on from there', async () => {
    const server = football({ ...running(5), period: 2 });
    await start();
    await press('Set clock');
    await fireEvent.changeText(screen.getByLabelText('Minutes'), '44');
    await press('Use this time');
    expect(screen.getByText(/^2nd half starts at 45:00/)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Minutes'), '55');
    await fireEvent.changeText(screen.getByLabelText('Seconds'), '75');
    await press('Use this time');
    expect(screen.getByText(/^Enter minutes and seconds/)).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Seconds'), '30');
    await press('Use this time');
    expect(screen.getByText(/^Change the clock from 50:\d\d to 55:30\?/)).toBeOnTheScreen();
    expect(server.applied).toEqual([]);
    await press(/^Yes, set it/);
    expect(server.applied).toMatchObject([
      { kind: 'clock', period: 2, running: true, periodEnded: false, elapsedMs: 10.5 * MINUTE },
    ]);
    expect(clockText()).toMatch(/^55:3/);
  });

  it('is set as of when the time was entered, not when it was confirmed', async () => {
    football(running(5));
    await start();
    await press('Set clock');
    await fireEvent.changeText(screen.getByLabelText('Minutes'), '30');
    await fireEvent.changeText(screen.getByLabelText('Seconds'), '00');
    await press('Use this time');
    await advance(20_000);
    await press(/^Yes, set it/);
    expect(clockText()).toMatch(/^30:2/);
  });

  it('is set to the time left in netball', async () => {
    const server = netball(running(5));
    await start('/live', NETBALL);
    await press('Set clock');
    await fireEvent.changeText(screen.getByLabelText('Minutes'), '12');
    await fireEvent.changeText(screen.getByLabelText('Seconds'), '00');
    await press('Use this time');
    await press(/^Yes, set it/);
    expect(server.applied).toMatchObject([{ kind: 'clock', period: 1, elapsedMs: 3 * MINUTE }]);
  });

  it('goes on after the app was in the background, also without a connection', async () => {
    football(running());
    await start();
    network.down = true;
    await act(async () => appState.change('background'));
    await advance(MINUTE);
    await act(async () => appState.change('active'));
    await advance(30_000);
    expect(clockText()).toMatch(/^13:3/);
  });

  it('keeps the screen awake', async () => {
    football(running());
    await start();
    expect(useKeepAwake).toHaveBeenCalled();
  });
});

describe('the phone', () => {
  it('that cannot save says so loudly, and shows nothing half', async () => {
    football(running());
    await start();
    disk.broken = /INSERT INTO ops/;
    await press('Dynamos: Goal');
    await press(/^9 Banda/);
    expect(alerts()[0]).toMatch(/^This phone could not save that/);
    expect(score('Dynamos 0, CAPS 0')).toBeOnTheScreen();
    expect(impactAsync).not.toHaveBeenCalled();
    disk.broken = null;
    // The question is still there, with the time of the first tap.
    await press(/^9 Banda/);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(alerts()).toEqual([]);
  });

  it('that saved it but cannot read it back still shows it', async () => {
    football(running());
    await start();
    network.down = true;
    disk.broken = /^SELECT op FROM ops/;
    await goal();
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    disk.broken = null;
    expect(await pending()).toHaveLength(1);
  });

  it('says so when the clock could not be saved', async () => {
    football();
    await start();
    disk.broken = /INSERT INTO ops/;
    await press('Start the match');
    expect(alerts()[0]).toMatch(/^This phone could not save that/);
    expect(button('Start the match')).toBeOnTheScreen();
  });
});

describe('sending', () => {
  it('does not call a match up to date that could not be fetched', async () => {
    football(running());
    await start();
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
    network.down = true;
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await advance(100);
    expect(screen.queryByText('Up to date')).toBeNull();
    expect(screen.getByText('Nothing to send · may be out of date')).toBeOnTheScreen();
    // An answer to what is sent brings the latest state too.
    await goal();
    network.down = false;
    await advance(15_000);
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
  });

  it('happens after each action, and then says so', async () => {
    const server = football(running());
    await start();
    expect(network.sent(SYNC)).toEqual([]);
    await goal();
    expect(server.applied).toHaveLength(1);
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
  });

  it('is tried every 15 seconds while anything waits, and not after', async () => {
    football(running());
    await start();
    network.down = true;
    await goal();
    const tried = network.sent(SYNC).length;
    await advance(15_000);
    expect(network.sent(SYNC)).toHaveLength(tried + 1);
    await advance(15_000);
    expect(network.sent(SYNC)).toHaveLength(tried + 2);
    network.down = false;
    await advance(15_000);
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
    const done = network.sent(SYNC).length;
    await advance(60_000);
    expect(network.sent(SYNC)).toHaveLength(done);
  });

  it('rests in the background, and is tried on coming back and when the connection returns', async () => {
    football(running());
    await start();
    offline();
    await act(async () => network.change(network.state));
    await goal();
    await act(async () => appState.change('background'));
    const before = network.requests.length;
    const time = clockText();
    await advance(5 * MINUTE);
    expect(network.requests).toHaveLength(before);
    expect(clockText()).toBe(time);
    await act(async () => appState.change('active'));
    await advance(100);
    expect(network.sent(SYNC).length).toBeGreaterThan(1);
    expect(clockText()).not.toBe(time);
    network.down = false;
    await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
    await advance(100);
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
  });

  it('ends when the match is closed', async () => {
    football(running());
    await start('');
    await press('Score this match');
    network.down = true;
    await goal();
    await act(async () => router.back());
    await advance(15_000);
    // The page of the match is still open.
    const before = network.sent(SYNC).length;
    await advance(15_000);
    expect(network.sent(SYNC)).toHaveLength(before + 1);
    await act(async () => router.back());
    await advance(100);
    const left = network.requests.length;
    await advance(MINUTE);
    expect(network.requests).toHaveLength(left);
  });

  it('is not planned again by an answer that comes after the match was closed', async () => {
    football(running());
    await start();
    let answer = (_: { status: number }) => {};
    network.on(SYNC, () => new Promise((resolve) => (answer = resolve)));
    await goal();
    await screen.unmount();
    await act(async () => answer({ status: 503 }));
    const left = network.requests.length;
    await advance(MINUTE);
    expect(network.requests).toHaveLength(left);
  });

  it('is done by one attempt at a time, and the next one has the rest', async () => {
    const server = football(running());
    const normal = network.routes.get(SYNC);
    await start();
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    network.on(SYNC, async (request) => {
      await gate;
      return normal?.(request) ?? { status: 500 };
    });
    await goal();
    await goal('CAPS: Goal', /^4 Sibanda/);
    expect(network.sent(SYNC)).toHaveLength(1);
    await act(async () => release());
    await advance(100);
    expect(network.sent(SYNC)).toHaveLength(2);
    expect(server.applied).toHaveLength(2);
  });

  it('happens on opening when something was left', async () => {
    const server = football(running());
    await start();
    network.down = true;
    await goal();
    await screen.unmount();
    network.down = false;
    await open('');
    expect(server.applied).toHaveLength(1);
  });

  it('tells no signal from a server that does not answer', async () => {
    football(running());
    await start();
    network.on(SYNC, { status: 503 });
    await goal();
    expect(screen.queryByText(/server can't be reached/)).toBeNull();
    await advance(15_000);
    expect(screen.getByText(/^The phone is connected, but the server can't be/)).toBeOnTheScreen();
    await act(async () => network.change({ isConnected: false }));
    expect(screen.queryByText(/server can't be reached/)).toBeNull();
    expect(screen.getByText(/^No signal/)).toBeOnTheScreen();
    // Nothing of this stops the scoring.
    await goal();
    expect(score('Dynamos 2, CAPS 0')).toBeOnTheScreen();
  });
});

describe('another phone', () => {
  const taken = () =>
    network.on(SYNC, ({ body }) =>
      (body as { takeOver?: boolean }).takeOver
        ? answerNormally(body)
        : { status: 409, body: { message: 'scoring.takenOver', holderName: 'Farai Dube' } },
    );
  let answerNormally = (_: unknown): { status: number; body?: unknown } => ({ status: 500 });

  it('taking over asks first and names the other scorer', async () => {
    football(running());
    const normal = network.routes.get(SYNC);
    answerNormally = (body) => normal?.({ body } as never) as never;
    await start();
    taken();
    await goal();
    expect(screen.getByText(/^Farai Dube is now scoring this match/)).toBeOnTheScreen();
    // Scoring goes on here.
    await goal('CAPS: Goal', /^4 Sibanda/);
    expect(score('Dynamos 1, CAPS 1')).toBeOnTheScreen();
    await press('Take over');
    expect(screen.getByText('Take over from Farai Dube?')).toBeOnTheScreen();
    const asked = () =>
      network.sent(SYNC).filter((r) => (r.body as { takeOver?: boolean }).takeOver).length;
    expect(asked()).toBe(0);
    await press('Yes, take over');
    expect(asked()).toBe(1);
    expect(screen.queryByText(/is now scoring/)).toBeNull();
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
    await goal();
    expect(asked()).toBe(1);
  });

  it('is asked for once: when no answer comes, it must be chosen again', async () => {
    football(running());
    await start();
    taken();
    await goal();
    await press('Take over');
    network.down = true;
    await press('Yes, take over');
    expect(alerts()[0]).toMatch(/^That did not work/);
    await press('Cancel');
    network.down = false;
    await advance(15_000);
    const last = network.sent(SYNC).at(-1)?.body as { takeOver?: boolean };
    expect(last.takeOver).toBeUndefined();
    expect(screen.getByText(/^Farai Dube is now scoring/)).toBeOnTheScreen();
  });
});

it('a take-over that was cancelled while it was tried says nothing later', async () => {
  football(running());
  await start();
  const holder = { message: 'scoring.takenOver', holderName: 'Farai Dube' };
  network.on(SYNC, { status: 409, body: holder });
  await goal();
  await press('Take over');
  expect(screen.getByText(/changes of the clock/)).toBeOnTheScreen();
  let answer = () => {};
  network.on(
    SYNC,
    () => new Promise((resolve) => (answer = () => resolve({ status: 409, body: holder }))),
  );
  await press('Yes, take over');
  await press('Cancel');
  await act(async () => answer());
  await advance(20);
  await press('Take over');
  expect(screen.queryByText(/^That did not work/)).toBeNull();
});

describe('what the server refuses', () => {
  it('a rejected action is explained in words, with Dismiss', async () => {
    const server = football(running());
    server.refuse = (op) => (op.kind === 'event' ? 'results.playerNotInLineup' : null);
    await start();
    await goal();
    expect(score('Dynamos 0, CAPS 0')).toBeOnTheScreen();
    await press(/^Needs attention/);
    expect(screen.getByText("Dynamos: Goal, 9 Banda, 13'")).toBeOnTheScreen();
    expect(
      screen.getByText("An event names a player who is not in that team's lineup"),
    ).toBeOnTheScreen();
    await press(/^Dismiss/);
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
    expect(await (await boot()).store.problems(FOOTBALL.id)).toEqual([]);
  });

  it('names an action of a period that the sport does not have', async () => {
    const server = football(running());
    server.refuse = () => 'results.invalidPeriod';
    await start();
    const { store } = await boot();
    await store.add('u1', FOOTBALL.id, {
      kind: 'event',
      type: 'goal',
      teamId: FOOTBALL.home.id,
      playerId: 'h9',
      period: 0,
      clockMs: 0,
    });
    await screen.unmount();
    await open();
    await press(/^Needs attention/);
    expect(screen.getByText('Dynamos: Goal, 9 Banda')).toBeOnTheScreen();
  });

  it('has a general sentence for a reason that this version does not know', async () => {
    const server = football(running());
    server.refuse = () => 'scoring.somethingNew';
    await start();
    await goal();
    await press(/^Needs attention/);
    expect(screen.getByText(/^The server did not accept this/)).toBeOnTheScreen();
    expect(screen.queryByText(/somethingNew/)).toBeNull();
  });
});

describe('two users of one phone', () => {
  async function other(): Promise<void> {
    const { store } = await boot();
    await store.add('u2', FOOTBALL.id, {
      kind: 'event',
      type: 'goal',
      teamId: FOOTBALL.home.id,
      playerId: 'h7',
      period: 1,
      clockMs: MINUTE,
    });
  }

  it("the match says that another user's actions are not sent, and leaves them alone", async () => {
    football(running());
    await start('');
    await other();
    await screen.unmount();
    await open('');
    expect(screen.getByText(/^1 action by someone else/)).toBeOnTheScreen();
    expect(screen.getByText('Up to date')).toBeOnTheScreen();
    await press('Score this match');
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
    expect(network.sent(SYNC)).toEqual([]);
  });

  it('what was refused of another user is not shown', async () => {
    const server = football(running());
    server.refuse = () => 'results.playerNotInLineup';
    await start();
    await goal();
    expect(button(/^Needs attention/)).toBeOnTheScreen();
    disk.raw('scoring.db').exec("UPDATE problems SET user_id = 'u2'");
    await screen.unmount();
    await open();
    expect(screen.queryByRole('button', { name: /^Needs attention/ })).toBeNull();
  });
});

describe('a match that is over or off', () => {
  it.each([
    ['ABANDONED', {}, /^This match was abandoned/],
    ['COMPLETED', { resultSource: 'EVENTS' }, /^This match is finished/],
    ['COMPLETED', { resultSource: 'MANUAL' }, /^An admin entered the result/],
  ] as const)('%s %j says so, and the clock is closed', async (status, more, text) => {
    const server = football({ ...running(), running: false, status, ...more });
    server.pack.fixture = {
      ...FOOTBALL,
      status,
      homeResult: { score: 3 },
      awayResult: { score: 2 },
      resultSource: 'resultSource' in more ? more.resultSource : null,
    };
    await start();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set clock' })).toBeNull();
    if ('resultSource' in more && more.resultSource === 'MANUAL') {
      expect(score('Dynamos 3, CAPS 2')).toBeOnTheScreen();
    }
  });

  it('that was scored on the web has no clock to log at, but its actions can be corrected', async () => {
    const server = football({ status: 'COMPLETED', resultSource: 'EVENTS' });
    server.apply({
      kind: 'event',
      opId: 'web',
      at: 0,
      type: 'goal',
      teamId: FOOTBALL.home.id,
      playerId: 'h9',
      period: 1,
      clockMs: 5 * MINUTE,
    });
    await start();
    expect(screen.queryByText(/^Start the match first/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dynamos: Goal' })).toBeNull();
    expect(button(/^Edit: Goal, 9 Banda, 6'/)).toBeOnTheScreen();
  });

  it('that is postponed takes no actions', async () => {
    football({ status: 'POSTPONED' });
    await start();
    expect(screen.getByText(/^This match is postponed or cancelled/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Dynamos: Goal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start the match' })).toBeNull();
  });

  it('a team manager sets lineups, but does not score', async () => {
    serve({ orgs: [org('o1', 'Harare League', ['TEAM_MANAGER'])], fixtures: [FOOTBALL] });
    football(running());
    await start('');
    expect(screen.queryByRole('button', { name: 'Score this match' })).toBeNull();
    expect(screen.getByText(/^You can set the lineups/)).toBeOnTheScreen();
    expect(button(/^Lineups/)).toBeOnTheScreen();
  });

  it('of a sport this version does not know says so', async () => {
    football({}, { ...FOOTBALL, sport: 'chessboxing' });
    await start('');
    expect(screen.getByText(/^This version of the app can't score/)).toBeOnTheScreen();
  });
});

describe('for everybody', () => {
  it('at twice the font size every action button is reachable', async () => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width: 360, height: 640, scale: 2, fontScale: 2 });
    football(running());
    await start();
    await goal();
    const inScroll = (node: ReturnType<typeof button>) => {
      let up: typeof node.parent = node;
      while (up && up.type !== 'RCTScrollView') up = up.parent;
      return up !== null && up !== undefined;
    };
    for (const name of ['Dynamos: Goal', 'CAPS: Substitution', 'Pause', /^Undo/]) {
      expect(inScroll(button(name))).toBe(true);
    }
    // Clock and score stay where they are.
    expect(inScroll(score('Dynamos 1, CAPS 0') as never)).toBe(false);
    expect(inScroll(screen.getByTestId('clock') as never)).toBe(false);
    // One below the other: half a screen is too narrow for a word of this size.
    expect(screen.getByTestId('teams').props.style.flexDirection).toBe('column');
    size.mockRestore();
  });

  it('at twice the font size a failure to save does not cover the screen', async () => {
    const size = jest.spyOn(Dimensions, 'get');
    size.mockReturnValue({ width: 360, height: 640, scale: 2, fontScale: 2 });
    football();
    await start();
    disk.broken = /INSERT INTO ops/;
    await press('Start the match');
    let up = screen.getByRole('alert').parent;
    while (up && up.type !== 'RCTScrollView') up = up.parent;
    expect(up).not.toBeNull();
    size.mockRestore();
  });

  it('on a phone 320 points wide the longest action keeps its word whole', async () => {
    football(running());
    await start();
    const label = 'Substitution';
    const style = button(`Dynamos: ${label}`).props.style as { paddingHorizontal: number };
    const column = (320 - 2 * 16 - 12) / 2;
    // At the largest text with two columns; in bold the word is about 5.6 times its size wide.
    const word = 5.6 * 17 * 1.15;
    expect(column - 2 * (style.paddingHorizontal + 2)).toBeGreaterThanOrEqual(word);
  });

  it('a change of the score is announced', async () => {
    football(running());
    await start();
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    announce.mockClear();
    await goal();
    expect(announce.mock.calls).toEqual([['Dynamos 1, CAPS 0']]);
    await press(/^Undo/);
    expect(announce.mock.calls.at(-1)?.[0]).toMatch(/^Undone: Goal, 9 Banda.*Dynamos 0, CAPS 0$/);
  });
});

describe('lineups', () => {
  const player = (name: string, state: string) => button(new RegExp(`^\\d* ?${name}.*${state}$`));

  it('start from the squad, and a tap goes from starting to the bench to out', async () => {
    const server = football();
    server.state.lineups.home = [];
    await start('/lineups');
    await press(/Banda.*Not in the lineup/);
    expect(player('Banda', 'Starting')).toBeOnTheScreen();
    await press(/Moyo.*Not in the lineup/);
    await press(/Moyo.*Starting/);
    expect(player('Moyo', 'On the bench')).toBeOnTheScreen();
    await press(/Zuva.*Not in the lineup/);
    await press(/Zuva.*Starting/);
    await press(/Zuva.*On the bench/);
    expect(player('Zuva', 'Not in the lineup')).toBeOnTheScreen();
    await press('Save lineups');
    expect(server.applied).toMatchObject([
      {
        kind: 'lineup',
        teamId: FOOTBALL.home.id,
        entries: [
          { playerId: 'h7', starter: false, shirtNumber: 7, position: null },
          { playerId: 'h9', starter: true, shirtNumber: 9, position: 'FWD' },
        ],
      },
    ]);
  });

  it('start from the last lineup, and only save the team that changed', async () => {
    const server = football();
    await start('/lineups');
    expect(player('Banda', 'Starting')).toBeOnTheScreen();
    expect(player('Dube', 'On the bench')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('radio', { name: 'CAPS' }));
    await press(/Khumalo.*On the bench/);
    await press('Save lineups');
    expect(server.applied).toMatchObject([{ kind: 'lineup', teamId: FOOTBALL.away.id }]);
  });

  it('follow what the server has, except for the team that is being changed', async () => {
    const server = football();
    await start('/lineups');
    await press(/Banda.*Starting/);
    for (const entry of server.state.lineups.home) entry.starter = true;
    for (const entry of server.state.lineups.away) entry.starter = true;
    await act(async () => appState.change('background'));
    await act(async () => appState.change('active'));
    await advance(100);
    expect(player('Banda', 'On the bench')).toBeOnTheScreen();
    expect(player('Dube', 'On the bench')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('radio', { name: 'CAPS' }));
    expect(player('Khumalo', 'Starting')).toBeOnTheScreen();
    await press('Save lineups');
    expect(server.applied).toMatchObject([{ kind: 'lineup', teamId: FOOTBALL.home.id }]);
  });

  it('explain a shirt number that is used twice, and save nothing', async () => {
    const server = football();
    await start('/lineups');
    await press('Edit 10 Dube');
    await fireEvent.changeText(screen.getByLabelText('Shirt number'), '9');
    await press('Done');
    await press('Save lineups');
    expect(alerts()).toEqual(['Dynamos: Banda and Dube both have number 9.']);
    expect(server.applied).toEqual([]);
    await press('Edit 9 Dube');
    await fireEvent.changeText(screen.getByLabelText('Shirt number'), '12');
    await fireEvent.press(screen.getByRole('radio', { name: 'Midfielder' }));
    await press('Done');
    await press('Save lineups');
    expect(alerts()).toEqual([]);
    expect(server.state.lineups.home.find((e) => e.playerId === 'h10')).toMatchObject({
      shirtNumber: 12,
      position: 'MID',
    });
  });

  describe('of a player of both squads', () => {
    /** Taps in the lineups of both teams, and what the match is then once all is sent. */
    async function moved(at: { home: boolean; away: boolean }) {
      const server = football();
      const both = (id: string, name: string, n: number) => {
        for (const side of ['home', 'away'] as const) {
          if (!server.pack.squads[side].some((p) => p.playerId === id)) {
            server.pack.squads[side].push({ playerId: id, name, shirtNumber: n, position: null });
          }
        }
      };
      both('h10', 'Dube', 10);
      both('a5', 'Khumalo', 5);
      await start('/lineups');
      network.down = true;
      const team = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
      const [leave, enter] = [/On the bench$/, /Not in the lineup$/];
      const tap = (name: string, state: RegExp) => press(new RegExp(`${name}.*${state.source}`));
      if (at.home) {
        await tap('Khumalo', enter);
        await team('CAPS');
        await tap('Khumalo', leave);
        await team('Dynamos');
      }
      if (at.away) {
        await tap('Dube', leave);
        await team('CAPS');
        await tap('Dube', enter);
      }
      await press('Save lineups');
      const { store } = await boot();
      const pack = await store.pack(FOOTBALL.id);
      if (!pack) throw new Error('no pack');
      const ops = await pending();
      const { lineups } = project(definition, pack, ops);
      const ids = (side: 'home' | 'away') => lineups[side].map((e) => e.playerId).sort();
      return { ops, home: ids('home'), away: ids('away') };
    }

    it('the team that gives up the player is sent first', async () => {
      const { home, away, ops } = await moved({ home: true, away: false });
      expect(home).toEqual(['a5', 'h1', 'h10', 'h11', 'h7', 'h9']);
      expect(away).toEqual(['a1', 'a4']);
      expect(ops).toHaveLength(2);
    });

    it('also in the other direction', async () => {
      const { home, away, ops } = await moved({ home: false, away: true });
      expect(home).toEqual(['h1', 'h11', 'h7', 'h9']);
      expect(away).toEqual(['a1', 'a4', 'a5', 'h10']);
      expect(ops).toHaveLength(2);
    });

    it('and when two change places', async () => {
      const { home, away } = await moved({ home: true, away: true });
      expect(home).toEqual(['a5', 'h1', 'h11', 'h7', 'h9']);
      expect(away).toEqual(['a1', 'a4', 'h10']);
    });
  });

  it('of netball need seven bibs', async () => {
    const server = netball();
    await start('/lineups', NETBALL);
    // The substitute starts too, without a bib.
    await press(/Q Sub.*On the bench/);
    await press(/Q Sub.*Not in the lineup/);
    await press('Save lineups');
    expect(alerts()[0]).toMatch(/Q Sub needs a position/);
    await press('Edit 8 Q Sub');
    await fireEvent.press(screen.getByRole('radio', { name: 'Goal Shooter' }));
    await press('Done');
    await press('Save lineups');
    expect(alerts()[0]).toMatch(/Q GS and Q Sub both play Goal Shooter/);
    await press(/Q Sub.*Starting/);
    await press(/Q C, Centre.*Starting/);
    await press('Save lineups');
    expect(server.applied).toEqual([]);
    expect(screen.getByText(/^Queens: nobody plays Centre/)).toBeOnTheScreen();
    await press('Save without them');
    expect(server.applied).toHaveLength(1);
  });

  it('may change after the start, with a note, but keep who has done something', async () => {
    const server = football(running());
    await start();
    await goal();
    await screen.unmount();
    await open('/lineups');
    expect(screen.getByText(/^The match has started/)).toBeOnTheScreen();
    await press(/Banda.*Starting/);
    await press(/Banda.*On the bench/);
    await press('Save lineups');
    expect(alerts()[0]).toMatch(/Banda has actions in this match/);
    expect(server.applied).toHaveLength(1);
  });

  it('ask before unsaved changes are lost', async () => {
    football();
    await start('');
    await press(/^Lineups/);
    await press(/Banda.*Starting/);
    await act(async () => router.back());
    expect(screen.getByText('Leave without saving?')).toBeOnTheScreen();
    await press('Cancel');
    expect(player('Banda', 'On the bench')).toBeOnTheScreen();
    await act(async () => router.back());
    await press('Leave');
    expect(button('Score this match')).toBeOnTheScreen();
  });
});
