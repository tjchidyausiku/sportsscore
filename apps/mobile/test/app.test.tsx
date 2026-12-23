import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { boot } from '@/boot';
import { disk, network, phone } from './fakes';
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
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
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
    await open('/score');
    expect(await screen.findByText('2 to send')).toBeOnTheScreen();
  });

  it('still shows a match with unsent actions that is too old for the list', async () => {
    await phoneOf(1);
    serve({ fixtures: [LATER] });
    await open('/score');
    expect(await screen.findByText('Ngezi')).toBeOnTheScreen();
    expect(screen.getByText('1 to send')).toBeOnTheScreen();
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
    expect(screen.getByText(/Ask an admin of Harare League/)).toBeOnTheScreen();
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
    expect(await screen.findByText(/^Saved on this phone/)).toBeOnTheScreen();
    await screen.unmount();

    network.down = true;
    await renderRouter('./app', { initialUrl: `/scoring/o1/${LATER.id}` });
    expect(await screen.findByText(/^Saved on this phone/)).toBeOnTheScreen();
  });

  it('says so when a match was never opened and there is no connection', async () => {
    await phoneOf();
    network.down = true;
    await renderRouter('./app', { initialUrl: `/scoring/o1/${LATER.id}` });
    expect(await screen.findByText(/is not saved on this phone yet/)).toBeOnTheScreen();
  });
});

describe('signing out', () => {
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
    await press('Cancel');
    expect(screen.queryByText(/^3 actions/)).toBeNull();
    expect(screen.getByText('Logged in as Rudo Moyo')).toBeOnTheScreen();
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(3);
  });

  it('after "Send now" has sent everything', async () => {
    await phoneOf(3);
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^3 actions/);
    await press('Send now');
    expect(await screen.findByText(/^You are not logged in/)).toBeOnTheScreen();
    expect(await (await boot()).store.unsentCount(ME.id)).toBe(0);
  });

  it('does not happen when "Send now" could not send everything', async () => {
    await phoneOf(1);
    network.down = true;
    await open('/settings');
    await press('Log out');
    await screen.findByText(/^1 action is/);
    await press('Send now');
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
    await press('Delete them');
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
