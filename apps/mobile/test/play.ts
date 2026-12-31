import type { ScoringOp, ScoringState, SideKey, SyncInput } from '@ss/sdk';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { boot } from '@/boot';
import { disk, network, type FakeRequest } from './fakes';
import { fixture, matchServer } from './server';

/** Matches to score in the real app, and what a scorer does in it. */

export const NOW = new Date('2026-12-23T12:00:00.000Z');
export const MINUTE = 60_000;
export const FOOTBALL = fixture('f1', 'Dynamos', 'CAPS', '2026-12-23T12:00:00.000Z');
export const NETBALL = fixture('n1', 'Queens', 'Stars', '2026-12-23T12:00:00.000Z', {
  sport: 'netball',
});
export const RUGBY = fixture('r1', 'Sables', 'Goshawks', '2026-12-23T12:00:00.000Z', {
  sport: 'rugby',
});
export const BASKETBALL = fixture('b1', 'Hoops', 'Dunkers', '2026-12-23T12:00:00.000Z', {
  sport: 'basketball',
});
export const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';

export const football = (state: Partial<ScoringState> = {}, of = FOOTBALL) => {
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
export const BIBS = ['GS', 'GA', 'WA', 'C', 'WD', 'GD', 'GK'];
export const netball = (state: Partial<ScoringState> = {}) => {
  const team = (name: string) => ({
    starters: BIBS.map((bib, i): [number, string, string] => [i + 1, `${name} ${bib}`, bib]),
    bench: [[8, `${name} Sub`] as [number, string]],
  });
  const server = matchServer(NETBALL, team('Q'), team('S'));
  Object.assign(server.state, state);
  return server;
};
export const basketball = (state: Partial<ScoringState> = {}) => {
  const server = matchServer(
    BASKETBALL,
    { starters: [[4, 'Mpofu']], bench: [[5, 'Gumbo']] },
    { starters: [[6, 'Zhou']], bench: [] },
  );
  Object.assign(server.state, state);
  return server;
};
/** Twelve minutes into the first period, by a clock that runs. */
export const running = (minutes = 12): Partial<ScoringState> => ({
  status: 'LIVE',
  period: 1,
  running: true,
  elapsedMs: 0,
  anchorAt: new Date(NOW.getTime() - minutes * MINUTE).toISOString(),
});

type Page = '' | '/live' | '/lineups' | '/report' | '/sign-off';
/** The whistle has gone at the end of this period. */
export const ended = (period: number, minutes: number): Partial<ScoringState> => ({
  status: 'LIVE',
  period,
  periodEnded: true,
  elapsedMs: minutes * MINUTE,
});

const MATCHES = [FOOTBALL, NETBALL, RUGBY, BASKETBALL];
/** `sides`: what the scorer chose to record before; null for nothing yet. */
export async function signedIn(sides: SideKey[] | null = ['home', 'away']): Promise<void> {
  const { session, store } = await boot();
  await session.signIn('rudo@example.com', 'correct horse');
  if (sides) {
    // The app forgets choices for matches that it does not have, and these come only later.
    const db = await disk.open('scoring.db');
    await db.execAsync(
      'CREATE TRIGGER IF NOT EXISTS keep BEFORE DELETE ON match_sides BEGIN SELECT RAISE(IGNORE); END',
    );
    for (const { id } of MATCHES) await store.setSides('u1', id, sides);
  }
  network.requests.length = 0;
}
export const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
export async function open(page: Page = '/live', of = FOOTBALL): Promise<void> {
  await renderRouter('./app', { initialUrl: `/scoring/o1/${of.id}${page}` });
  await advance(100);
  // The phone got its sides, before anything was logged. Most tests are about what comes then.
  const isJoin = ({ path, body }: FakeRequest) =>
    path.endsWith('/sync') && !(body as SyncInput).take && !(body as SyncInput).ops.length;
  network.requests.splice(0, Infinity, ...network.requests.filter((r) => !isJoin(r)));
}
export async function start(
  page: Page = '/live',
  of = FOOTBALL,
  sides?: SideKey[] | null,
): Promise<void> {
  await signedIn(sides);
  await open(page, of);
}
export const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** A person reads the next question before answering it. */
export const READ_MS = 420;
export async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(button(name));
  await advance(READ_MS);
}
/** Two taps in the same moment, before the screen can change. */
export async function twice(name: string | RegExp): Promise<void> {
  const { props } = button(name);
  await act(async () => {
    props.onClick?.({ stopPropagation() {}, persist() {} });
    props.onClick?.({ stopPropagation() {}, persist() {} });
  });
  await advance(READ_MS);
}
export async function goal(
  action = 'Dynamos: Goal',
  player: string | RegExp = /^9 Banda/,
): Promise<void> {
  await press(action);
  await press(player);
  if (screen.queryByRole('button', { name: 'No assist' })) await press('No assist');
  await advance(600);
}
/** The players that the question on screen offers. */
export const offered = () =>
  screen
    .getAllByRole('button')
    .map((b) => String(b.props.accessibilityLabel))
    .filter((label) => /^\d/.test(label));
export const pending = async (id = FOOTBALL.id): Promise<ScoringOp[]> =>
  (await boot()).store.pending(id);
export const events = (ops: ScoringOp[]) => ops.flatMap((op) => (op.kind === 'event' ? [op] : []));
export const clocks = (ops: ScoringOp[]) => ops.flatMap((op) => (op.kind === 'clock' ? [op] : []));
export const score = (text: string) => screen.getByLabelText(text);
export const offline = () => {
  network.down = true;
  network.state = { isConnected: false, isInternetReachable: false };
};
export const alerts = () =>
  screen.queryAllByRole('alert').map((a) => within(a).getByText(/./).props.children as string);
export const clockText = () => screen.getByTestId('clock').props.children as string;
