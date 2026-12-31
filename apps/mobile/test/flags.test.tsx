import { act, fireEvent, screen, within } from 'expo-router/testing-library';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { boot } from '@/boot';
import { network } from './fakes';
import {
  advance,
  button,
  ended,
  events,
  FOOTBALL,
  football,
  goal,
  MINUTE,
  NOW,
  offered,
  open,
  pending,
  press,
  running,
  score,
  start,
  twice,
} from './play';
import { serve } from './server';

/** One team disagrees with the other. This phone is the app; the other one is `phoneOf`. */

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  serve({ fixtures: [FOOTBALL] });
});

const find = (name: string | RegExp) => screen.queryByRole('button', { name });
const text = (what: string | RegExp) => screen.queryByText(what);
const type = (label: string | RegExp, value: string) =>
  act(async () => fireEvent.changeText(screen.getByLabelText(label), value));
/** Long enough for the news of the other phone. */
const news = () => advance(12_500);

const HOME_GOAL = {
  kind: 'event' as const,
  type: 'goal',
  teamId: FOOTBALL.home.id,
  playerId: 'h9',
  period: 1,
  clockMs: 4 * MINUTE,
};
const AWAY_GOAL = { ...HOME_GOAL, teamId: FOOTBALL.away.id, playerId: 'a4' };
const THEIR_GOAL = /^Disagree: Goal, 4 Sibanda, 5', CAPS/;
const FLAGGED_GOAL =
  /^Take the flag back: Goal, 4 Sibanda, 5', CAPS\. Your team says this is wrong/;

/** Dynamos on this phone, CAPS on another, and a goal of CAPS. */
async function twoTeams(state = running(), away: object[] = [AWAY_GOAL]) {
  const server = football(state);
  Object.assign(server.pack, { mySides: ['home'], teamSides: ['home'] });
  const theirs = server.phoneOf('Tendai', ['away']);
  theirs(away as never);
  await start('/live', FOOTBALL, ['home']);
  return { server, theirs };
}
const flags = (server: ReturnType<typeof football>) => server.state.flags;
const flagOps = (ops: { kind: string }[]) => ops.filter((op) => /flag/i.test(op.kind));

describe('disagreeing with an entry of the other team', () => {
  it('takes two taps, and changes no score', async () => {
    const { server } = await twoTeams();
    await press(THEIR_GOAL);
    await press('This is wrong');
    expect(flags(server)).toMatchObject([
      { bySide: 'home', about: 'e1', note: null, outcome: 'open' },
    ]);
    expect(score('Dynamos 0, CAPS 1')).toBeOnTheScreen();
    expect(text(/Your team says this is wrong/)).toBeOnTheScreen();
    expect(text('1 entry to settle')).toBeOnTheScreen();
  });

  it('stands out with a sign and in full ink, not by its colour alone', async () => {
    const { theirs } = await twoTeams(running(), [
      AWAY_GOAL,
      { kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 0 } },
    ]);
    await press(THEIR_GOAL);
    await press('This is wrong');
    expect(theirs).toBeDefined();
    const ink = StyleSheet.flatten(screen.getByText("Goal, 4 Sibanda, 5'").props.style).color;
    for (const what of ['Your team says this is wrong', 'CAPS says something is missing']) {
      const line = screen.getByText(what);
      const { color, fontWeight } = StyleSheet.flatten(line.props.style);
      expect([color, fontWeight]).toEqual([ink, '600']);
      expect(
        within(
          screen.getAllByTestId('flag-line').find((l) => within(l).queryByText(what)) as never,
        ).getByTestId('flag-icon', { includeHiddenElements: true }),
      ).toBeTruthy();
    }
  });

  it('two taps in the same moment send one flag', async () => {
    const { server } = await twoTeams();
    await press(THEIR_GOAL);
    await twice('This is wrong');
    expect(flagOps(server.applied)).toHaveLength(1);
  });

  it('can have a note, which has a limit', async () => {
    const { server } = await twoTeams();
    await press(THEIR_GOAL);
    await type(/^Note for CAPS/, 'x'.repeat(201));
    await press('This is wrong');
    expect(text('Write at most 200 characters, on one line.')).toBeOnTheScreen();
    expect(flagOps(await pending())).toEqual([]);
    await type(/^Note for CAPS/, ' It was offside ');
    await press('This is wrong');
    expect(flags(server)).toMatchObject([{ note: 'It was offside' }]);
    expect(text(/Your team says this is wrong: It was offside/)).toBeOnTheScreen();
  });

  it('works without a connection, and arrives later', async () => {
    const { server } = await twoTeams();
    network.down = true;
    await press(THEIR_GOAL);
    await press('This is wrong');
    expect(text(/Your team says this is wrong/)).toBeOnTheScreen();
    expect(flagOps(await pending())).toHaveLength(1);
    network.down = false;
    await act(async () => network.change({ isConnected: true, isInternetReachable: true }));
    await advance(60_000);
    expect(flags(server)).toHaveLength(1);
    expect(await pending()).toEqual([]);
  });

  it('is taken back from the same place, and can come again', async () => {
    const { server } = await twoTeams();
    await press(THEIR_GOAL);
    await press('This is wrong');
    await advance(700);
    // The row says what a tap does now.
    expect(find(THEIR_GOAL)).toBeNull();
    expect(text('Disagree')).toBeNull();
    expect(text('Take the flag back')).toBeOnTheScreen();
    await press(FLAGGED_GOAL);
    expect(find('This is wrong')).toBeNull();
    await press('Take the flag back');
    expect(flags(server)).toMatchObject([{ outcome: 'withdrawn' }]);
    expect(text(/to settle/)).toBeNull();
    await advance(700);
    await press(THEIR_GOAL);
    await press('This is wrong');
    expect(flags(server)).toMatchObject([{ outcome: 'withdrawn' }, { outcome: 'open' }]);
  });

  it('also when the match is over, without finishing it again', async () => {
    const { server } = await twoTeams({ ...ended(2, 90), status: 'COMPLETED' });
    Object.assign(server.state, { resultSource: 'EVENTS', officialScore: { home: 0, away: 1 } });
    server.state.revision += 1;
    await news();
    await press(THEIR_GOAL);
    await press('This is wrong');
    expect(flags(server)).toHaveLength(1);
    expect(server.applied.filter((op) => op.kind === 'finish')).toEqual([]);
  });

  it('not once an admin has decided that the entry stands', async () => {
    const { server } = await twoTeams();
    await press(THEIR_GOAL);
    await press('This is wrong');
    server.decide('f1', 'dismissed');
    await news();
    expect(text(/An admin decided that this stands/)).toBeOnTheScreen();
    expect(find(THEIR_GOAL)).toBeNull();
  });

  it('says so when the other team removes the entry while the question is open', async () => {
    const { theirs, server } = await twoTeams();
    await press(THEIR_GOAL);
    theirs([{ kind: 'void', eventId: 'e1' }]);
    await news();
    expect(text('Already settled')).toBeOnTheScreen();
    expect(find('This is wrong')).toBeNull();
    expect(flags(server)).toEqual([]);
  });

  it('is not offered to a phone that records both teams, or for own entries', async () => {
    football(running());
    await start('/live', FOOTBALL);
    await goal();
    await goal('CAPS: Goal', /^4 Sibanda/);
    expect(find(/^Disagree/)).toBeNull();
    expect(find('Something is missing')).toBeNull();
  });
});

describe('on a signed match', () => {
  const WARNING =
    /^Dynamos, CAPS signed this result off\. Disagreeing clears that, and it has to be signed again/;

  /** Finished, both done, and signed by these. */
  async function signed(...sides: ('home' | 'away')[]) {
    const { server, theirs } = await twoTeams(ended(2, 90));
    const { deviceId } = (await boot()).scoring;
    theirs([{ kind: 'finish' }, { kind: 'done', side: 'away' }]);
    server.phoneOf('Rudo', ['home'], deviceId)([{ kind: 'done', side: 'home' }]);
    for (const side of sides) server.signFor(side, side, side);
    await news();
    await news();
    return server;
  }

  it('says that a flag removes the signatures, before it does', async () => {
    const server = await signed('home', 'away');
    await press(THEIR_GOAL);
    expect(text(WARNING)).toBeOnTheScreen();
    expect(server.state.signOffs).toHaveLength(2);
    await press('This is wrong');
    expect(server.state.signOffs).toEqual([]);
  });

  it('also when something is missing', async () => {
    const server = await signed('home', 'away');
    await press('Something is missing');
    await press('Red Card');
    expect(text(WARNING)).toBeOnTheScreen();
    await press('Tell CAPS');
    expect(server.state.signOffs).toEqual([]);
  });

  it('but not of one signature, which stays', async () => {
    const server = await signed('away');
    await press(THEIR_GOAL);
    expect(text(/signed this result off/)).toBeNull();
    await press('This is wrong');
    expect(server.state.signOffs).toHaveLength(1);
  });
});

describe('something is missing', () => {
  it('needs the action and one more tap for now', async () => {
    const { server } = await twoTeams();
    await press('Something is missing');
    await press('Red Card');
    await press('Tell CAPS');
    expect(flags(server)).toMatchObject([
      { bySide: 'home', about: null, missing: { type: 'redCard', period: 1 }, outcome: 'open' },
    ]);
    // The time of the first tap.
    const { clockMs } = flags(server)[0]?.missing ?? { clockMs: 0 };
    expect(Math.floor(clockMs / MINUTE)).toBe(12);
    expect(text(/Your team says something is missing/)).toBeOnTheScreen();
  });

  it('takes another minute and a note, but no minute that was not played', async () => {
    const { server } = await twoTeams();
    await press('Something is missing');
    await press('Goal');
    await type('Minute', '70');
    await press('Tell CAPS');
    expect(text(/That minute has not been played/)).toBeOnTheScreen();
    await type('Minute', '8');
    await type(/^Note for CAPS/, 'Header');
    await press('Tell CAPS');
    expect(flags(server)).toMatchObject([
      { missing: { type: 'goal', period: 1, clockMs: 7 * MINUTE }, note: 'Header' },
    ]);
  });

  it('is taken back', async () => {
    const { server } = await twoTeams();
    await press('Something is missing');
    await press('Goal');
    await press('Tell CAPS');
    await advance(700);
    await press("Take the flag back: Goal, 13'");
    expect(flags(server)).toMatchObject([{ outcome: 'withdrawn' }]);
    expect(text(/something is missing/)).toBeNull();
  });
});

describe('the team that is told', () => {
  it('sees it with the note at its entry, and corrects from there', async () => {
    const { server, theirs } = await twoTeams(running(), []);
    await goal();
    const about = { eventId: server.state.events[0]?.id };
    theirs([{ kind: 'flag', side: 'away', about, note: 'It was Moyo' }]);
    await news();
    expect(text(/CAPS says this is wrong: It was Moyo/)).toBeOnTheScreen();
    await press(/^Edit: Goal, 9 Banda.*CAPS says this is wrong: It was Moyo/);
    // Also in the panel, above what can be changed.
    const lines = screen.getAllByText(/./).map((e) => [e.props.children].flat().join(''));
    const panel = lines.slice(lines.indexOf('Correct this action'));
    expect(panel[1]).toBe('CAPS says this is wrong: It was Moyo');
    await press(/^Player/);
    await press(/^7 Moyo/);
    await press('Save changes');
    expect(flags(server)).toMatchObject([{ outcome: 'corrected' }]);
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
    expect(text(/says this is wrong/)).toBeNull();
  });

  it('finds a flagged entry however long ago it was, in its place', async () => {
    const goals = Array.from({ length: 20 }, (_, i) => ({
      ...HOME_GOAL,
      clockMs: i * MINUTE,
    }));
    const { server, theirs } = await twoTeams(running(30), []);
    const { deviceId } = (await boot()).scoring;
    server.phoneOf('Rudo', ['home'], deviceId)(goals);
    await news();
    const shown = () =>
      screen
        .getAllByRole('button')
        .map((b) => /^Edit: Goal, 9 Banda, (\d+)'/.exec(String(b.props.accessibilityLabel))?.[1])
        .filter((minute) => minute !== undefined);
    const latest = Array.from({ length: 12 }, (_, i) => String(20 - i));
    expect(shown()).toEqual(latest);

    const about = (n: number) => ({ eventId: server.state.events[n]?.id });
    theirs([
      { kind: 'flag', side: 'away', about: about(1) },
      { kind: 'flag', side: 'away', about: about(4) },
      { kind: 'flag', side: 'away', about: about(18) },
    ]);
    await news();
    expect(text('3 entries to settle')).toBeOnTheScreen();
    expect(shown()).toEqual([...latest, '5', '2']);
    expect(find('Show all 20')).not.toBeNull();
    await press('Show all 20');
    expect(shown()).toHaveLength(20);
  });

  it('adds what is missing with the time of the flag, once it knows the player', async () => {
    const { server, theirs } = await twoTeams(running(), []);
    const missing = { type: 'goal', period: 1, clockMs: 3 * MINUTE };
    theirs([{ kind: 'flag', side: 'away', missing, note: 'Your own goal scorer knows' }]);
    await news();
    expect(text(/CAPS says something is missing/)).toBeOnTheScreen();
    await press("Add it: Goal, 4'");
    expect(offered().length).toBeGreaterThan(0);
    await press(/^9 Banda/);
    expect(events(server.applied)).toMatchObject([
      { teamId: FOOTBALL.home.id, playerId: 'h9', ...missing, answers: 'f1' },
    ]);
    expect(flags(server)).toMatchObject([{ outcome: 'corrected' }]);
    await press('No assist');
    expect(text(/something is missing/)).toBeNull();
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
  });

  it('adds it for who was on then, not for who is on now', async () => {
    const { theirs } = await twoTeams(running(30), [
      { kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 3 * MINUTE } },
    ]);
    await press('Dynamos: Substitution');
    await press(/^9 Banda/);
    await press(/^10 Dube/);
    await advance(700);
    expect(theirs).toBeDefined();
    await press("Add it: Goal, 4'");
    expect(offered().join()).toMatch(/9 Banda/);
    expect(offered().join()).not.toMatch(/10 Dube/);
  });

  it('hears of it once', async () => {
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { theirs, server } = await twoTeams(running(), []);
    await goal();
    said.mockClear();
    const about = { eventId: server.state.events[0]?.id };
    theirs([
      { kind: 'flag', side: 'away', about },
      { kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 0 } },
    ]);
    await news();
    await news();
    const all = said.mock.calls.map(([what]) => what).join(' | ');
    expect(all.match(/CAPS says this is wrong/g)).toHaveLength(1);
    expect(all.match(/CAPS says something is missing/g)).toHaveLength(1);
  });

  it('does not hear of old ones when the page opens, nor of its own', async () => {
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await twoTeams(running(), [
      AWAY_GOAL,
      { kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 0 } },
    ]);
    await press(THEIR_GOAL);
    await press('This is wrong');
    await news();
    expect(said.mock.calls.join()).not.toMatch(/says/);
  });

  it('a flag never disables a button to record', async () => {
    const { theirs } = await twoTeams(running(), []);
    theirs([{ kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 0 } }]);
    await news();
    expect(button('Dynamos: Goal')).toBeEnabled();
    await goal();
    expect(score('Dynamos 1, CAPS 0')).toBeOnTheScreen();
  });

  it('counts what is open in words, for both teams', async () => {
    await twoTeams(running(), [
      AWAY_GOAL,
      { kind: 'flag', side: 'away', missing: { type: 'goal', period: 1, clockMs: 0 } },
    ]);
    await press(THEIR_GOAL);
    await press('This is wrong');
    expect(text('2 entries to settle')).toBeOnTheScreen();
  });
});

it('says in words what the server refused', async () => {
  const { server } = await twoTeams();
  server.refuse = (op) => (op.kind === 'flag' ? 'scoring.flagSamePhone' : null);
  await press(THEIR_GOAL);
  await press('This is wrong');
  await advance(1000);
  await screen.unmount();
  await open('');
  await press(/needs attention/i);
  expect(text(/Disagreeing with CAPS: Goal, 4 Sibanda/)).toBeOnTheScreen();
  expect(text(/This phone records both teams/)).toBeOnTheScreen();
});
