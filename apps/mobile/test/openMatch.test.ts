import { boot } from '@/boot';
import type { OpenMatch } from '@/scoring/openMatch';
import { disk } from './fakes';
import { ended, FOOTBALL, football, MINUTE, NOW, pending, running, signedIn } from './play';
import { serve } from './server';

/** A match that is read again while it is being read or changed. */

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const goal = {
  kind: 'event' as const,
  type: 'goal',
  teamId: FOOTBALL.home.id,
  playerId: 'h9',
  period: 1,
  clockMs: MINUTE,
};

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  serve({ fixtures: [FOOTBALL] });
});

async function opened(server: ReturnType<typeof football>) {
  await signedIn();
  const { openMatches, store } = await boot();
  const match = openMatches.get('u1', 'o1', FOOTBALL.id);
  const close = match.subscribe(() => {});
  await wait(100);
  /** The phone receives what the server has now. */
  const receive = () => {
    const times = { sentAt: Date.now(), receivedAt: Date.now() };
    void store.savePack('u1', 'o1', server.answer(), times);
  };
  return { match, close, receive };
}
/** Only to have the match read again. */
const readAgain = (match: OpenMatch) => void match.dismiss('none');

it.each([
  ['a running', running()],
  [
    'a finished',
    { ...ended(2, 45), status: 'COMPLETED' as const, resultSource: 'EVENTS' as const },
  ],
])('a correction in %s match sees a removal that arrives while it looks', async (_, state) => {
  const server = football(state);
  server.apply({ ...goal, opId: 'g1', at: 0 });
  const { match, close, receive } = await opened(server);
  disk.readMs = 10;
  const done = match.correct({ opId: 'g1', eventId: null }, { playerId: 'h7' });
  await wait(5);
  for (const event of server.state.events) event.voided = true;
  server.state.revision += 1;
  receive();
  readAgain(match);
  await wait(500);
  expect(await done).toBe(false);
  disk.readMs = 0;
  expect(await pending()).toEqual([]);
  expect(server.applied).toHaveLength(1);
  close();
});

it('an action is in the match when `act` resolves, also when the match is read again', async () => {
  const { match, close } = await opened(football(running()));
  disk.readMs = 10;
  let shown: boolean | undefined;
  void match.act(goal).then(([op]) => {
    shown = match.state().match?.timeline.some((e) => e.opId === op?.opId);
  });
  for (let i = 0; i < 10; i++) {
    await wait(5);
    readAgain(match);
  }
  await wait(1500);
  expect(shown).toBe(true);
  close();
});

it('an undo and its score show together, also when the match is read again', async () => {
  const { match } = await opened(football(running()));
  await match.act(goal);
  await wait(100);
  const seen = new Set<string>();
  const close = match.subscribe(() => {
    const { undone, match: now } = match.state();
    seen.add(`${undone ? 'undone' : 'there'} ${now?.score.home}`);
  });
  disk.readMs = 10;
  void match.undo();
  await wait(5);
  readAgain(match);
  await wait(500);
  expect([...seen].filter((s) => s !== 'there 1')).toEqual(['undone 0']);
  close();
});

it('a correction still resolves when the last of several reads fails', async () => {
  const { match, close } = await opened(football(running()));
  const [op] = await match.act(goal);
  await wait(100);
  disk.readMs = 10;
  const done = match.correct({ opId: op?.opId ?? null, eventId: null }, { playerId: 'h7' });
  await wait(15);
  readAgain(match);
  await wait(5);
  disk.broken = /FROM problems/;
  await wait(500);
  expect(await done).toBe(true);
  expect(match.state().match?.timeline).toMatchObject([{ playerId: 'h7' }]);
  close();
});
