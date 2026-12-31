import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { Dimensions, StyleSheet } from 'react-native';
import { boot } from '@/boot';
import { QUIET_MS } from '@/ui';
import { disk, network, phone, secure } from './fakes';
import { fixture, ME, org, ORG, pack, secrets, serve } from './server';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const TODAY = fixture('f-today', 'Dynamos', 'CAPS United', '2026-12-23T13:00:00.000Z');
const LIVE = fixture('f-live', 'Highlanders', 'Chicken Inn', '2026-12-23T11:30:00.000Z', {
  status: 'LIVE',
});
const LATER = fixture('f-later', 'Ngezi', 'Herentals', '2026-12-27T13:00:00.000Z');
const PAST = fixture('f-past', 'Manica', 'Triangle', '2026-12-20T13:00:00.000Z', {
  status: 'COMPLETED',
  homeResult: { score: 2 },
  awayResult: { score: 1 },
});
const FIXTURES = [PAST, LIVE, TODAY, LATER];

/** A phone on which somebody has signed in before, and maybe logged something. */
async function phoneOf(unsent = 0): Promise<void> {
  const app = await boot();
  await app.session.signIn('rudo@example.com', 'correct horse');
  if (unsent > 0) {
    const at = Date.now();
    await app.store.savePack(ME.id, ORG.id, pack(TODAY), { sentAt: at, receivedAt: at });
    for (let i = 0; i < unsent; i++) await app.store.add(ME.id, TODAY.id, { kind: 'finish' });
  }
  network.requests.length = 0;
}

async function open(url: string): Promise<void> {
  await renderRouter('./app', { initialUrl: url });
  await screen.findByRole('button', { name: /, tab, 1 of/ });
}
/** `renderRouter` adds this to `screen`, but not to its type. */
const pathname = () => (screen as unknown as { getPathname(): string }).getPathname();
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
/** For a question that has just appeared: it takes no answer before anybody could read it. */
async function readAndPress(name: string): Promise<void> {
  await act(() => jest.advanceTimersByTimeAsync(QUIET_MS + 50));
  await press(name);
}
const alertText = async () =>
  within(await screen.findByRole('alert')).getByText(/./).props.children as string;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  serve({ fixtures: FIXTURES });
});

describe('for a visitor', () => {
  it('has four tabs, and needs no account for the first two', async () => {
    await open('/');
    expect(screen.getAllByRole('button', { name: /, tab, / })).toHaveLength(4);
    expect(screen.getByText('Your teams will be here')).toBeOnTheScreen();
    expect(network.requests).toEqual([]);
  });

  it('offers to sign in instead of the matches', async () => {
    await open('/score');
    expect(screen.getByText('Log in to score matches')).toBeOnTheScreen();
    await press('Log in');
    expect(await screen.findByLabelText('Password')).toBeOnTheScreen();
  });
});

describe('signing in', () => {
  async function fill(): Promise<void> {
    await fireEvent.changeText(screen.getByLabelText('Email'), ' rudo@example.com ');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'correct horse');
  }

  it('leads to the matches', async () => {
    await open('/score');
    await press('Log in');
    await screen.findByLabelText('Password');
    await fill();
    await press('Log in');
    expect(await screen.findByText(/CAPS United/)).toBeOnTheScreen();
    expect(network.sent('POST /auth/login')[0]?.body).toEqual({
      email: 'rudo@example.com',
      password: 'correct horse',
    });
  });

  it('shows the translated message for a wrong password', async () => {
    network.on('POST /auth/login', { status: 401, body: { message: 'auth.invalidCredentials' } });
    await open('/score');
    await press('Log in');
    await screen.findByLabelText('Password');
    await fill();
    await press('Log in');
    expect(await alertText()).toBe('Invalid email or password');
    expect(secrets()).toBe('');
  });
});

describe('the score tab', () => {
  it("lists today's matches first, with live ones in words", async () => {
    await phoneOf();
    await open('/score');
    await screen.findByText(/CAPS United/);
    const headings = screen.getAllByRole('header').map((h) => h.props.children as unknown);
    expect(headings.filter((h) => h !== 'Score')).toEqual(['Today', 'Sun 27 Dec', 'Sun 20 Dec']);
    const rows = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string);
    const matches = rows.filter((label) => / v /.test(label ?? ''));
    expect(matches.map((label) => label.split(',')[0])).toEqual([
      'Highlanders v Chicken Inn',
      'Dynamos v CAPS United',
      'Ngezi v Herentals',
      'Manica v Triangle',
    ]);
    expect(matches[0]).toContain('Live');
    expect(matches[1]).toContain('15:00');
    expect(matches[3]).toContain('2 – 1');
    expect(screen.getByText('Live')).toBeOnTheScreen();
    expect(screen.getByText(/^Last updated/)).toBeOnTheScreen();
    expect(network.sent('GET /orgs/*/scoring/fixtures')[0]?.path).toContain(
      'from=2026-12-16&to=2026-12-30',
    );
  });

  it('works offline from the last list', async () => {
    await phoneOf();
    await open('/score');
    await screen.findByText(/CAPS United/);
    await screen.unmount();

    network.down = true;
    network.state = { isConnected: false, isInternetReachable: false };
    await open('/score');
    expect(await screen.findByText(/CAPS United/)).toBeOnTheScreen();
    expect(screen.getByText(/^Last updated/)).toBeOnTheScreen();
    expect(await screen.findByText(/^No connection/)).toBeOnTheScreen();
  });

  it('tries even when the phone says that it has no connection', async () => {
    await phoneOf();
    network.state = { isConnected: false };
    await open('/score');
    expect(await screen.findByText(/CAPS United/)).toBeOnTheScreen();
  });

  it('keeps the matches that are near for later, three at a time, and says nothing of failures', async () => {
    const near = Array.from({ length: 7 }, (_, i) =>
      fixture(`n${i}`, `Home ${i}`, `Away ${i}`, '2026-12-24T09:00:00.000Z'),
    );
    serve({ fixtures: [...near, LATER, PAST] });
    let open_ = 0;
    let most = 0;
    network.on('GET /orgs/*/scoring/fixtures/*', async (request) => {
      most = Math.max(most, ++open_);
      await new Promise((r) => setTimeout(r, 100));
      open_ -= 1;
      const found = near.find((f) => request.path.endsWith(f.id));
      return found && found.id !== 'n3' ? { status: 200, body: pack(found) } : { status: 500 };
    });
    await phoneOf();
    await open('/score');
    await screen.findByText(/Away 0/);
    await waitFor(() => expect(network.sent('GET /orgs/*/scoring/fixtures/*')).toHaveLength(7));
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(most).toBe(3);
    expect(screen.queryByRole('alert')).toBeNull();
    const kept = await (await boot()).store.packs(ME.id);
    expect(kept.map((p) => p.fixture.id).sort()).toEqual(['n0', 'n1', 'n2', 'n4', 'n5', 'n6']);
  });

  it('marks a match with unsent actions in words', async () => {
    await phoneOf(2);
    network.on('POST /orgs/*/scoring/fixtures/*/sync', { status: 503 });
    await open('/score');
    expect(await screen.findByText('Finished on this phone · 2 to send')).toBeOnTheScreen();
  });

  it('still shows a match with unsent actions that is too old for the list', async () => {
    await phoneOf(1);
    serve({ fixtures: [LATER] });
    network.on('POST /orgs/*/scoring/fixtures/*/sync', { status: 503 });
    await open('/score');
    expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
    expect(screen.getByText('Finished on this phone · 1 to send')).toBeOnTheScreen();
    expect(screen.getByText('CAPS United')).toBeOnTheScreen();
  });

  it('is updated by pulling it down, roles included', async () => {
    serve({ orgs: [org('o1', 'Harare League', ['PLAYER'])], fixtures: FIXTURES });
    await phoneOf();
    await open('/score');
    await screen.findByText("You can't score matches yet");
    network.on('GET /orgs', { status: 200, body: [ORG] });
    const [list] = screen.container.queryAll((element) => element.props.refreshControl);
    await act(async () => list?.props.refreshControl.props.onRefresh());
    expect(await screen.findByText('CAPS United')).toBeOnTheScreen();
  });

  it('tells a member without a scoring role why the list is empty', async () => {
    serve({ orgs: [org('o1', 'Harare League', ['PLAYER'])] });
    await phoneOf();
    await open('/score');
    expect(await screen.findByText("You can't score matches yet")).toBeOnTheScreen();
    const [why] = screen.getAllByText(/Ask an admin of Harare League/);
    expect(why?.props.children).toBe(
      'Scorers, team scorers, team managers and admins can. Ask an admin of Harare League to add you as a scorer for your team, or join one match with a code.',
    );
    expect(network.sent('GET /orgs/*/scoring/fixtures')).toEqual([]);
  });

  it('names the organisation for someone in more than one', async () => {
    serve({ orgs: [ORG, org('o2', 'Bulawayo Schools', ['PLAYER'])], fixtures: [TODAY] });
    await phoneOf();
    await open('/score');
    expect(await screen.findByText(/Harare League/)).toBeOnTheScreen();
  });

  it('opens a match, which is then there without a connection', async () => {
    await phoneOf();
    await open('/score');
    await screen.findByText(/Ngezi/);
    await press(/^Ngezi v Herentals/);
    expect(await screen.findByRole('button', { name: 'Both teams' })).toBeOnTheScreen();
    await screen.unmount();

    network.down = true;
    await renderRouter('./app', { initialUrl: `/scoring/o1/${LATER.id}` });
    expect(await screen.findByRole('button', { name: 'Both teams' })).toBeOnTheScreen();
  });

  it('says so when a match was never opened and there is no connection', async () => {
    await phoneOf();
    network.down = true;
    await renderRouter('./app', { initialUrl: `/scoring/o1/${LATER.id}` });
    expect(await screen.findByText(/is not saved on this phone yet/)).toBeOnTheScreen();
  });
});

describe('the score tab, when things go wrong', () => {
  const LISTS = 'GET /orgs/*/scoring/fixtures';
  const pull = async () => {
    const [list] = screen.container.queryAll((element) => element.props.refreshControl);
    await act(async () => list?.props.refreshControl.props.onRefresh());
  };
  const saved = () =>
    JSON.parse(
      String(
        disk.raw('app.db').prepare("SELECT value FROM key_value WHERE key = 'matches'").get()
          ?.value,
      ),
    ) as { lists: Record<string, { at: number; fixtures: { id: string }[] }> };

  it('keeps a match with unsent actions when the scoring role is gone', async () => {
    await phoneOf(2);
    serve({ orgs: [org('o1', 'Harare League', ['PLAYER'])] });
    network.on('POST /orgs/*/scoring/fixtures/*/sync', { status: 503 });
    await open('/score');
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(await screen.findByText('CAPS United')).toBeOnTheScreen();
    expect(screen.getByText('Finished on this phone · 2 to send')).toBeOnTheScreen();
  });

  it('keeps it when the organisation is gone, at the time of its own timezone', async () => {
    await phoneOf(1);
    serve({ orgs: [] });
    await open('/score');
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(await screen.findByText('CAPS United')).toBeOnTheScreen();
    expect(screen.getByText('15:00')).toBeOnTheScreen();
    await press(/^Dynamos v CAPS United/);
    expect(pathname()).toBe(`/scoring/o1/${TODAY.id}`);
  });

  it('lists a match with refused actions, and says so', async () => {
    await phoneOf(1);
    const { store } = await boot();
    const [op] = await store.pending(TODAY.id, ME.id);
    const at = Date.now();
    await store.settle(
      TODAY.id,
      [{ opId: String(op?.opId), outcome: 'rejected', error: 'scoring.invalid' }],
      null,
      { sentAt: at, receivedAt: at },
    );
    serve({ orgs: [org('o1', 'Harare League', ['PLAYER'])] });
    await open('/score');
    expect(await screen.findByText('1 not accepted')).toBeOnTheScreen();
  });

  it('shows and saves only the latest answer, whichever comes last', async () => {
    await phoneOf();
    const answers: ((fixtures: unknown[]) => void)[] = [];
    network.on(LISTS, () => new Promise((r) => answers.push((body) => r({ status: 200, body }))));
    await open('/score');
    await waitFor(() => expect(answers).toHaveLength(1));
    jest.setSystemTime(NOW.getTime() + 5000);
    await pull();
    await waitFor(() => expect(answers).toHaveLength(2));
    jest.setSystemTime(NOW.getTime() + 9000);
    await act(async () => answers[1]?.([LATER]));
    expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
    await act(async () => answers[0]?.([PAST]));
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(screen.getByText('Ngezi')).toBeOnTheScreen();
    expect(screen.queryByText('Manica')).toBeNull();
    expect(saved().lists.o1?.fixtures.map((f) => f.id)).toEqual([LATER.id]);
    // As old as the question, not as the answer.
    expect(saved().lists.o1?.at).toBe(NOW.getTime() + 5000);
  });

  it.each([
    ['before', [0, 1]],
    ['after', [1, 0]],
  ])('keeps a good answer that comes %s a later question fails', async (_, order) => {
    await phoneOf();
    const answers: ((answer: { status: number; body?: unknown }) => void)[] = [];
    network.on(LISTS, () => new Promise((r) => answers.push(r)));
    await open('/score');
    await waitFor(() => expect(answers).toHaveLength(1));
    jest.setSystemTime(NOW.getTime() + 5000);
    await pull();
    await waitFor(() => expect(answers).toHaveLength(2));
    for (const which of order) {
      const answer = which === 0 ? { status: 200, body: [TODAY, LATER] } : { status: 503 };
      await act(async () => answers[which]?.(answer));
      await act(() => jest.advanceTimersByTimeAsync(100));
    }
    expect(screen.getByText('Ngezi')).toBeOnTheScreen();
    expect(screen.getByText(/^The list could not be updated/)).toBeOnTheScreen();
    expect(saved().lists.o1?.at).toBe(NOW.getTime());
    const packs = await (await boot()).store.packs(ME.id);
    expect(packs.map((p) => p.fixture.id)).toEqual([TODAY.id]);
  });

  it('takes no late answer of an organisation that the user has left meanwhile', async () => {
    await phoneOf();
    let answer = (): void => {};
    network.on(
      LISTS,
      () => new Promise((r) => (answer = () => r({ status: 200, body: FIXTURES }))),
    );
    await open('/score');
    await waitFor(() => expect(network.sent(LISTS)).toHaveLength(1));
    network.on('GET /orgs', { status: 200, body: [] });
    await pull();
    await act(() => jest.advanceTimersByTimeAsync(100));
    await act(async () => answer());
    await act(() => jest.advanceTimersByTimeAsync(100));
    expect(screen.queryByText('Ngezi')).toBeNull();
    expect(saved().lists).not.toHaveProperty(ORG.id);
    expect(await (await boot()).store.packs(ME.id)).toEqual([]);
  });

  it('goes on without the saved list when that cannot be read', async () => {
    await phoneOf();
    await open('/score');
    await screen.findByText('Ngezi');
    await screen.unmount();
    disk.broken = /SELECT value.* matches/;
    await open('/score');
    expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
    expect(screen.getByText(/^This phone could not save or read/)).toBeOnTheScreen();
  });

  it('takes a damaged saved list for none', async () => {
    await phoneOf();
    disk
      .raw('app.db')
      .exec("INSERT OR REPLACE INTO key_value (key, value) VALUES ('matches', '{\"userId')");
    await open('/score');
    expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
  });

  it.each([
    ['the list', /INTO key_value.* matches/],
    ['a match for later', /INSERT INTO matches/],
  ])('says so when it could not save %s', async (_, broken) => {
    await phoneOf();
    disk.broken = broken;
    await open('/score');
    expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
    expect(await screen.findByText(/^This phone could not save or read/)).toBeOnTheScreen();
  });

  it('says so when it cannot count what is unsent', async () => {
    await phoneOf(1);
    disk.broken = /FROM matches m/;
    await open('/score');
    expect(await screen.findByText(/^This phone could not save or read/)).toBeOnTheScreen();
  });

  it('says that the list failed when only a kept match is there', async () => {
    await phoneOf(1);
    network.down = true;
    await open('/score');
    expect(await screen.findByText('CAPS United')).toBeOnTheScreen();
    expect(await screen.findByText(/^The list could not be updated/)).toBeOnTheScreen();
    expect(screen.queryByText(/^Last updated/)).toBeNull();
  });
});

describe('a match', () => {
  const show = () => renderRouter('./app', { initialUrl: `/scoring/o1/${TODAY.id}` });

  it('that is saved says how old it is when there is no connection', async () => {
    await phoneOf(1);
    jest.setSystemTime(NOW.getTime() + 60 * 60_000);
    network.down = true;
    await show();
    const text = await screen.findByText(/^This match could not be updated/);
    // The minutes: the hours are those of the phone's timezone.
    expect(text.props.children).toMatch(/23 Dec, \d\d:00/);
    expect(screen.getByText(/^Saved on this phone/)).toBeOnTheScreen();
  });

  it('that cannot be read says so, and can be tried again', async () => {
    await phoneOf(1);
    disk.broken = /FROM matches m/;
    await show();
    expect(await screen.findByText(/^This phone could not save or read/)).toBeOnTheScreen();
    disk.broken = null;
    await press('Try again');
    expect(await screen.findByRole('button', { name: /^Lineups/ })).toBeOnTheScreen();
  });

  it('that cannot be saved is not called offline', async () => {
    await phoneOf();
    disk.broken = /INSERT INTO matches/;
    await show();
    expect(await screen.findByText(/^This phone could not save or read/)).toBeOnTheScreen();
    expect(screen.queryByText(/is not saved on this phone yet/)).toBeNull();
  });
});

describe('a repeated tap opens a screen once:', () => {
  const twice = async (name: string | RegExp) => {
    const button = screen.getByRole('button', { name });
    await act(async () => {
      button.props.onClick?.({ stopPropagation() {}, persist() {} });
      button.props.onClick?.({ stopPropagation() {}, persist() {} });
    });
  };
  it.each([
    ['the sign-in page from the score tab', '/score', 'Log in', '/sign-in', false],
    ['the sign-in page from the settings', '/settings', 'Log in', '/sign-in', false],
    ['a match', '/score', /^Ngezi v/, `/scoring/o1/${LATER.id}`, true],
  ])('%s', async (_, from, name, to, member) => {
    if (member) await phoneOf();
    await open(from);
    await screen.findByRole('button', { name });
    await twice(name);
    expect(pathname()).toBe(to);
    await act(async () => router.back());
    expect(pathname()).toBe(from);
  });
});

it('offers to try again when the saved sign-in cannot be read', async () => {
  await phoneOf();
  secure.failReads = true;
  await open('/score');
  expect(await screen.findByText(/^Your login could not be read/)).toBeOnTheScreen();
  secure.failReads = false;
  await press('Try again');
  expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
});

it('makes the tab bar higher for large text', async () => {
  const size = jest.spyOn(Dimensions, 'get');
  const height = async (fontScale: number) => {
    size.mockReturnValue({ width: 360, height: 700, scale: 2, fontScale });
    await open('/');
    const bar = screen.container.queryAll(
      (e) => e.props.role === 'tablist' || e.props.accessibilityRole === 'tablist',
    )[0];
    let node = bar;
    while (node && StyleSheet.flatten(node.props.style)?.height === undefined) {
      node = node.parent ?? undefined;
    }
    const found = StyleSheet.flatten(node?.props.style)?.height as number;
    await screen.unmount();
    return found;
  };
  const normal = await height(1);
  expect(await height(1.6)).toBeGreaterThanOrEqual(normal + 8);
  size.mockRestore();
});

describe('signing out', () => {
  it('can be cancelled while it is sending, which stops that', async () => {
    // The app tries again after a pause that is partly random: here always the same.
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
    await phoneOf(2);
    const SYNC = 'POST /orgs/*/scoring/fixtures/*/sync';
    const normal = network.routes.get(SYNC);
    let answer = (): void => {};
    // What the app sends by itself fails until the question is on screen.
    network.on(SYNC, { status: 503 });
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^2 actions/);
    network.on(SYNC, async (request) => {
      await new Promise<void>((r) => (answer = r));
      return normal!(request);
    });
    const before = network.sent(SYNC).length;
    await readAndPress('Send now');
    expect(screen.getByRole('button', { name: 'Delete them' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await readAndPress('Cancel');
    expect(screen.queryByText(/^2 actions/)).toBeNull();
    // Even an answer that says all was sent must not sign out any more.
    await act(async () => answer());
    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(screen.getByText('Logged in as Rudo Moyo')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Log out' })).toBeEnabled();
    // That one, and then the app's own again.
    expect(network.sent(SYNC)).toHaveLength(before + 2);
    random.mockRestore();
  });

  it('says so when the phone cannot look for unsent actions', async () => {
    await phoneOf(1);
    disk.broken = /COUNT/;
    await open('/settings');
    await press('Log out');
    expect(await alertText()).toMatch(/^This phone could not save or read/);
    expect(screen.getByText('Logged in as Rudo Moyo')).toBeOnTheScreen();
  });

  it('says so when not everything could be deleted', async () => {
    await phoneOf(1);
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^1 action is/);
    disk.broken = /DELETE FROM match_users/;
    await readAndPress('Delete them');
    expect(await screen.findByText(/^You are not logged in/)).toBeOnTheScreen();
    expect(await alertText()).toMatch(/^This phone could not save or read/);
  });

  it('with nothing unsent does not ask', async () => {
    await phoneOf();
    await open('/settings');
    expect(screen.getByText('Logged in as Rudo Moyo')).toBeOnTheScreen();
    await press('Log out');
    expect(await screen.findByText(/^You are not logged in/)).toBeOnTheScreen();
    expect(secrets()).toBe('');
  });

  it('with unsent actions asks first, and says how many', async () => {
    await phoneOf(3);
    await open('/settings');
    await press('Log out');
    expect(await screen.findByText(/^3 actions are saved only on this phone/)).toBeOnTheScreen();
    for (const name of ['Send now', 'Delete them', 'Cancel']) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }
    await readAndPress('Cancel');
    expect(screen.queryByText(/^3 actions/)).toBeNull();
    expect(screen.getByText('Logged in as Rudo Moyo')).toBeOnTheScreen();
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(3);
  });

  it('after "Send now" has sent everything', async () => {
    await phoneOf(3);
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^3 actions/);
    await readAndPress('Send now');
    expect(await screen.findByText(/^You are not logged in/)).toBeOnTheScreen();
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(0);
  });

  it('does not happen when "Send now" could not send everything', async () => {
    await phoneOf(1);
    network.down = true;
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^1 action is/);
    await readAndPress('Send now');
    expect(await alertText()).toMatch(/server could not be reached. You are still logged in/);
    expect(screen.getByRole('button', { name: 'Delete them' })).toBeEnabled();
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(1);
    expect(secrets()).not.toBe('');
  });

  it('after "Delete them" leaves nothing to send', async () => {
    await phoneOf(2);
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^2 actions/);
    await readAndPress('Delete them');
    expect(await screen.findByText(/^You are not logged in/)).toBeOnTheScreen();
    expect(network.sent('POST /orgs/*/scoring/fixtures/*/sync')).toEqual([]);
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(0);
  });

  it('by the server says that the actions are still here', async () => {
    await phoneOf(2);
    network.on('GET /me', { status: 401 });
    network.on('POST /auth/refresh', { status: 401 });
    await open('/score');
    expect(await screen.findByText(/^You have been logged out. 2 actions/)).toBeOnTheScreen();
  });
});

describe('settings', () => {
  it("follow the phone's language, and say that it is not complete", async () => {
    phone.languages = ['fr', 'nd', 'en'];
    await open('/settings');
    expect(screen.getByText('Most text is still in English.')).toBeOnTheScreen();
  });

  it('say so when the language could not be saved', async () => {
    await open('/settings');
    disk.broken = /INTO key_value.* language/;
    await fireEvent.press(screen.getByRole('radio', { name: 'English' }));
    expect(await alertText()).toMatch(/^This phone could not save or read/);
  });

  it('change the language, and remember it', async () => {
    await open('/settings');
    expect(screen.getByRole('radio', { name: 'Same as the phone' })).toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'chiShona' }));
    expect(await screen.findByRole('button', { name: 'Pinda' })).toBeOnTheScreen();
    await screen.unmount();
    await open('/settings');
    expect(screen.getByRole('button', { name: 'Pinda' })).toBeOnTheScreen();
  });
});

it('explains itself when the saved matches cannot be opened', async () => {
  disk.raw('scoring.db').exec('PRAGMA user_version = 99');
  await renderRouter('./app', { initialUrl: '/' });
  expect(await screen.findByText(/could not be opened/)).toBeOnTheScreen();
  disk.raw('scoring.db').exec('PRAGMA user_version = 0');
  await press('Try again');
  expect(await screen.findByText('Your teams will be here')).toBeOnTheScreen();
});
