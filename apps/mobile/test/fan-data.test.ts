import type { PublicFixture, PublicMatch } from '@ss/sdk';
import { boot } from '@/boot';
import { MAX_CHARS, MAX_ROWS, openFanCache } from '@/fan/cache';
import type { FanData } from '@/fan/data';
import { isId, isPostSlug, isSlug } from '@/fan/ids';
import { plan } from '@/fan/plan';
import { steadyNow } from '@/fan/steady';
import {
  goal,
  match,
  message,
  NOT_PUBLIC,
  playing,
  PREMIER,
  serveSites,
  site,
  whole,
} from './fan-server';
import { disk, network } from './fakes';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const GAME = match('f1', 'Dynamos', 'CAPS', '2026-12-23T11:50:00.000Z');
const KEY = 'match/harare/f1';
const later = (ms: number) => jest.advanceTimersByTimeAsync(ms);

async function start() {
  const { fan } = await boot();
  return fan;
}
type Fan = Awaited<ReturnType<typeof start>>;
const loadMatch = (fan: Fan) => fan.data.load(KEY, () => fan.site('harare').fixture('f1'), 'pull');
const shown = (data: FanData) => data.newest(GAME).fixture;
const rows = () =>
  disk.raw('app.db').prepare('SELECT key, value FROM fan_answers ORDER BY key').all() as {
    key: string;
    value: string;
  }[];

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

describe('which of two answers counts', () => {
  it('an older message never replaces a newer one', async () => {
    const fan = await start();
    fan.data.message(message('harare', playing(GAME, [2, 0], 5)));
    fan.data.message(message('harare', playing(GAME, [1, 0], 4)));
    expect(shown(fan.data).live?.home).toBe(2);
    expect(shown(fan.data).revision).toBe(5);
  });

  it('a slow request never replaces a newer message, and the message is what is saved', async () => {
    let answer = (_: PublicMatch): void => {};
    network.on(
      'GET /public/sites/*/fixtures/*',
      () => new Promise((r) => (answer = (body) => r({ status: 200, body }))),
    );
    const fan = await start();
    const loading = loadMatch(fan);
    await later(0);
    answer(whole(playing(GAME, [0, 0], 1)));
    await loading;
    const second = loadMatch(fan);
    await later(0);
    fan.data.message(message('harare', playing(GAME, [1, 0], 2), [goal(9, 'home', 'Tino')]));
    answer(whole(playing(GAME, [0, 0], 1)));
    await second;
    const held = fan.data.entry<PublicMatch>(KEY);
    expect(shown(fan.data).live?.home).toBe(1);
    expect(held.data?.timeline).toHaveLength(1);
    expect(held.failure).toBeNull();
    await later(5000);
    expect(rows()[0]?.value).toContain('Tino');
  });

  it('a message that comes before the first answer brings its timeline along', async () => {
    let answer = (_: PublicMatch): void => {};
    network.on(
      'GET /public/sites/*/fixtures/*',
      () => new Promise((r) => (answer = (body) => r({ status: 200, body }))),
    );
    const fan = await start();
    const loading = loadMatch(fan);
    await later(0);
    fan.data.message(message('harare', playing(GAME, [1, 0], 2), [goal(9, 'home', 'Tino')]));
    const past = [{ ...GAME, id: 'f0' }];
    answer(whole(playing(GAME, [0, 0], 1), { pastMeetings: past }));
    await loading;
    const { data } = fan.data.entry<PublicMatch>(KEY);
    expect(data?.revision).toBe(2);
    expect(data?.timeline).toHaveLength(1);
    expect(data?.pastMeetings).toHaveLength(1);
  });

  it('at the same revision the later question wins: a new kickoff does not raise it', async () => {
    const sites = serveSites({ site: site('harare', 'Harare League'), fixtures: [GAME] });
    const fan = await start();
    const list = () => fan.site('harare').fixtures({ view: 'upcoming' });
    await fan.data.load('fixtures/harare/all/upcoming', list, 'pull');
    const moved = { ...GAME, kickoffAt: '2026-12-24T13:00:00.000Z' };
    sites[0]!.fixtures = [moved];
    await loadMatch(fan);
    expect(shown(fan.data).kickoffAt).toBe(moved.kickoffAt);
    // Asked before, answered after.
    const old: ((items: PublicFixture[]) => void)[] = [];
    network.on(
      'GET /public/sites/*/fixtures',
      () =>
        new Promise((r) =>
          old.push((items) => r({ status: 200, body: { items, nextCursor: null } })),
        ),
    );
    const slow = fan.data.load('fixtures/harare/all/upcoming', list, 'pull');
    await later(0);
    await loadMatch(fan);
    old[0]?.([GAME]);
    await slow;
    expect(shown(fan.data).kickoffAt).toBe(moved.kickoffAt);
  });

  it('a clock goes on from the newest time of the server, also when a copy arrives later', async () => {
    const fan = await start();
    fan.data.message(message('harare', playing(GAME, [0, 0], 3, { elapsedMs: 600_000 })));
    const first = fan.data.newest(GAME).clock;
    const copy = playing(GAME, [0, 0], 3, { elapsedMs: 600_000 });
    await later(20_000);
    // The phone's own HTTP cache gave the same answer again.
    fan.data.message(message('harare', copy));
    expect(fan.data.newest(GAME).clock).toEqual(first);
    expect(steadyNow() - (first?.anchorAt ?? 0)).toBe(20_000);
  });
});

describe('what the phone keeps', () => {
  it('is replaced entirely, so that a name that is no longer given is gone', async () => {
    const sites = serveSites({
      site: site('harare', 'Harare League'),
      fixtures: [GAME],
      matches: { f1: { timeline: [goal(9, 'home', 'Tino Banda')] } },
    });
    const fan = await start();
    await loadMatch(fan);
    expect(disk.dump()).toContain('Tino Banda');
    sites[0]!.matches = { f1: { timeline: [goal(9, 'home', null)] } };
    await loadMatch(fan);
    expect(disk.dump()).not.toContain('Tino Banda');
  });

  it('has no player of a site that shows none any more', async () => {
    const sites = serveSites({
      site: site('harare', 'Harare League'),
      fixtures: [GAME],
      matches: { f1: { timeline: [goal(9, 'home', 'Tino Banda')] } },
    });
    const fan = await start();
    await loadMatch(fan);
    await later(10 * 60_000);
    sites[0]!.site = site('harare', 'Harare League', { showPlayers: false });
    await fan.data.load('site/harare', () => fan.site('harare').get(), 'pull');
    await later(0);
    expect(disk.dump()).not.toContain('Tino Banda');
    expect(fan.data.entry(KEY).data).toBeNull();
  });

  it('writes no player into a list, also not after the site stopped showing players', async () => {
    const other = match('f2', 'Ngezi', 'Triangle', '2026-12-23T11:55:00.000Z');
    const sites = serveSites({
      site: site('harare', 'Harare League'),
      fixtures: [GAME, other],
      matches: { f2: { timeline: [goal(9, 'home', 'Tino Banda')] } },
    });
    const fan = await start();
    const LIST = 'fixtures/harare/all/upcoming';
    const list = () => rows().find(({ key }) => key === LIST)?.value;
    await fan.data.load(LIST, () => fan.site('harare').fixtures({ view: 'upcoming' }), 'pull');
    await fan.data.load('match/harare/f2', () => fan.site('harare').fixture('f2'), 'pull');
    // A field that a later server adds does not slip in either.
    const more = { ...playing(GAME, [1, 0], 2), scorers: ['Farai Moyo'] };
    fan.data.message(message('harare', more, [goal(3, 'home', 'Rudo Dube')]));
    await later(2000);
    expect(list()).toContain('"revision":2');
    expect(list()).not.toMatch(/Tino Banda|Rudo Dube|Farai Moyo|timeline|lineups/);

    await later(10 * 60_000);
    sites[0]!.site = site('harare', 'Harare League', { showPlayers: false });
    await fan.data.load('site/harare', () => fan.site('harare').get(), 'pull');
    fan.data.message(message('harare', playing(GAME, [2, 0], 3)));
    await later(2000);
    expect(disk.dump()).not.toMatch(/Tino Banda|Rudo Dube|Farai Moyo/);
  });

  it('deletes what an earlier version of the app kept', async () => {
    await start();
    disk
      .raw('app.db')
      .exec(
        "CREATE TABLE IF NOT EXISTS fan_cache (value TEXT); INSERT INTO fan_cache (value) VALUES ('Tino Banda')",
      );
    await start();
    expect(disk.dump()).not.toContain('Tino Banda');
  });

  it.each([
    ['news/harare', { items: [{ slug: 'a', title: 'A', excerpt: '' }], nextCursor: null }],
    ['post/harare/a', { slug: 'a', title: 'A', body: 'B' }],
  ])('refuses an answer with a date that cannot be written: %s', async (key, answer) => {
    const fan = await start();
    for (const publishedAt of ['soon', '', '+275760-09-13T00:00:00Z', '2026-13-45T00:00:00Z', 7]) {
      const bad =
        'items' in answer
          ? { ...answer, items: [{ ...answer.items[0], publishedAt }] }
          : { ...answer, publishedAt };
      await fan.data.load(key, () => Promise.resolve(bad), 'pull');
      expect(fan.data.entry(key)).toMatchObject({ data: null, failure: 'unreachable' });
    }
    expect(rows()).toEqual([]);
    const badGame = { ...GAME, kickoffAt: '+275760-09-13T00:00:00Z' };
    await fan.data.load(KEY, () => Promise.resolve(whole(badGame)), 'pull');
    expect(fan.data.entry(KEY).data).toBeNull();
  });

  it('counts damaged rows as none', async () => {
    serveSites({ site: site('harare', 'Harare League'), fixtures: [GAME] });
    await loadMatch(await start());
    const db = disk.raw('app.db');
    for (const value of ['{"id":', '7', '{"id":"f1"}', '{"id":"f1","timeline":[null]}', 'null']) {
      db.prepare('UPDATE fan_answers SET value = ?').run(value);
      const fan = await start();
      await fan.data.read(KEY);
      expect(fan.data.entry(KEY).data).toBeNull();
    }
  });

  it('is limited: the oldest unused goes first, what is followed last', async () => {
    const cache = await openFanCache(disk.open('limit.db'), () => new Set(['mine']));
    const keys = () =>
      (disk.raw('limit.db').prepare('SELECT key FROM fan_answers').all() as { key: string }[]).map(
        (row) => row.key,
      );
    await cache.write('match/mine/f0', {}, 1);
    for (let i = 0; i < MAX_ROWS - 1; i++) {
      await later(1000);
      await cache.write(`match/other/f${i}`, {}, 1);
    }
    await later(1000);
    // Used again, so no longer the oldest.
    await cache.read('match/other/f0');
    await later(1000);
    await cache.write('match/other/new', {}, 1);
    expect(keys()).toHaveLength(MAX_ROWS);
    expect(keys()).toEqual(expect.arrayContaining(['match/mine/f0', 'match/other/f0']));
    expect(keys()).not.toContain('match/other/f1');
    await cache.write('match/other/big', 'x'.repeat(MAX_CHARS / 4), 1);
    await cache.write('match/other/big2', 'x'.repeat(MAX_CHARS / 4), 1);
    const { size } = disk
      .raw('limit.db')
      .prepare('SELECT SUM(LENGTH(value)) AS size FROM fan_answers')
      .get() as { size: number };
    expect(size).toBeLessThanOrEqual(MAX_CHARS);
  });

  it('does not stop anything when it cannot be written', async () => {
    serveSites({ site: site('harare', 'Harare League'), fixtures: [GAME] });
    const fan = await start();
    disk.broken = /fan_answers/;
    await loadMatch(fan);
    expect(fan.data.entry<PublicMatch>(KEY).data?.id).toBe('f1');
  });
});

describe('a site that is no longer public', () => {
  async function seen() {
    serveSites({ site: site('harare', 'Harare League'), fixtures: [GAME] });
    const fan = await start();
    await loadMatch(fan);
    await fan.data.load('site/harare', () => fan.site('harare').get(), 'pull');
    return fan;
  }

  it('leaves nothing behind, and a late answer does not bring it back', async () => {
    const fan = await seen();
    let answer = (): void => {};
    network.on(
      'GET /public/sites/*/fixtures/*',
      () => new Promise((r) => (answer = () => r({ status: 200, body: whole(GAME) }))),
    );
    const late = loadMatch(fan);
    await later(0);
    network.on('GET /public/sites/*', NOT_PUBLIC);
    await fan.data.load('site/harare', () => fan.site('harare').get(), 'pull');
    answer();
    await late;
    fan.data.message(message('harare', playing(GAME, [1, 0], 2)));
    await later(5000);
    expect(rows()).toEqual([]);
    expect(fan.data.entry(KEY)).toMatchObject({ data: null, failure: 'unpublished' });
  });

  it.each([
    ['no connection', () => void (network.down = true)],
    ['a server that fails', () => network.on('GET /public/sites/*', { status: 503 })],
    ['a page of a public Wi-Fi', () => network.on('GET /public/sites/*', { status: 200 })],
    [
      'a 404 that is not of the API',
      () => network.on('GET /public/sites/*', { status: 404, body: { message: 'Cannot GET /' } }),
    ],
  ])('is not what %s means', async (_, breaks) => {
    const fan = await seen();
    breaks();
    await fan.data.load('site/harare', () => fan.site('harare').get(), 'pull');
    expect(fan.data.entry('site/harare')).toMatchObject({
      data: { name: 'Harare League' },
      failure: 'unreachable',
    });
    expect(rows()).toHaveLength(2);
  });
});

it('asks nothing by itself for a minute after "too many requests"', async () => {
  serveSites({ site: site('harare', 'Harare League'), fixtures: [GAME] });
  network.on('GET /public/sites/*', { status: 429, body: { message: 'rate.limited' } });
  const fan = await start();
  const ask = () => fan.data.load('site/harare', () => fan.site('harare').get(), 'stale');
  await ask();
  await later(30_000);
  await ask();
  expect(network.requests).toHaveLength(1);
  await later(31_000);
  await ask();
  expect(network.requests).toHaveLength(2);
});

it('says that it could not ask, when the server wants quiet', async () => {
  serveSites({ site: site('harare', 'Harare League'), fixtures: [GAME] });
  network.on('GET /public/sites/*', { status: 429, body: { message: 'rate.limited' } });
  const fan = await start();
  await fan.data.load('site/harare', () => fan.site('harare').get(), 'stale');
  await fan.data.load(KEY, () => fan.site('harare').fixture('f1'), 'stale');
  expect(network.requests).toHaveLength(1);
  expect(fan.data.entry(KEY)).toMatchObject({ data: null, failure: 'unreachable' });
});

it('asks once when two pages want the same', async () => {
  serveSites({ site: site('harare', 'Harare League') });
  const fan = await start();
  const ask = () => fan.data.load('site/harare', () => fan.site('harare').get(), 'stale');
  await Promise.all([ask(), ask()]);
  await later(5000);
  await ask();
  expect(network.requests).toHaveLength(1);
});

it('sends no session with a public request, and the credential of the phone if there is one', async () => {
  serveSites({ site: site('harare', 'Harare League') });
  const fan = await start();
  await fan.site('harare').get();
  expect(network.requests[0]).toMatchObject({ token: null, device: null });
});

it.each([
  ['harare-league', true, true, true],
  ['Harare', false, true, false],
  ['a', false, true, true],
  ['../me', false, false, false],
  ['a/b', false, false, false],
  ['x%2F', false, false, false],
  ['', false, false, false],
  ['x'.repeat(90), false, false, false],
])('checks %p from a link', (text, slug, id, post) => {
  expect([isSlug(text), isId(text), isPostSlug(text)]).toEqual([slug, id, post]);
});

describe('what to ask for the follows of one organisation', () => {
  const other = {
    ...PREMIER,
    id: 'c2',
    seasons: [{ ...PREMIER.seasons[0]!, divisions: [{ id: 'd2', name: 'Two' }] }],
  };
  const past = {
    ...PREMIER.seasons[0]!,
    id: 's0',
    current: false,
    endsOn: '2025-05-31',
    divisions: [{ id: 'd0', name: 'Old' }],
  };
  const all = [{ ...PREMIER, seasons: [...PREMIER.seasons, past] }, other];
  const targets = { teams: [] as string[], competitions: [] as string[], fixtures: [] as string[] };

  it('one or two teams or divisions: only theirs', () => {
    const { filters } = plan({ ...targets, teams: ['t1'], competitions: ['c1'] }, all, NOW);
    expect(filters).toEqual([{ teamId: 't1' }, { divisionId: 'd1' }]);
  });

  it('more: everything of it once', () => {
    const { filters, wants } = plan({ ...targets, teams: ['t1', 't2', 't3'] }, all, NOW);
    expect(filters).toEqual([{}]);
    expect(wants(GAME)).toBe(false);
    expect(wants({ ...GAME, home: { ...GAME.home, id: 't3' } })).toBe(true);
  });

  it('single matches: no list', () => {
    const { filters, wants } = plan({ ...targets, fixtures: ['f1'] }, all, NOW);
    expect(filters).toEqual([]);
    expect(wants(GAME)).toBe(true);
  });
});
