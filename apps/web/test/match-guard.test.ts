import { ApiError, type ApiClient, type ExpectedMatch, type SideResult } from '@ss/sdk';
import { describe, expect, it, vi } from 'vitest';
import { changeMatch, type MatchChange } from '../lib/match-guard';
import { seenResult } from '../lib/seen-result';

interface Match {
  status?: string;
  revision?: number;
  /** Who runs the clock. */
  clock?: { deviceId: string; name: string } | null;
  /** Who records the sides, home first. */
  seats?: { deviceId: string; name: string }[];
  home?: SideResult | null;
  away?: SideResult | null;
  source?: 'EVENTS' | 'MANUAL' | null;
  signOffs?: { role: string; method: string; name: string; signedAt: string }[];
  /** The ids of the disagreements that are open. */
  flags?: string[];
  /** Whether somebody was in a lineup, so that there are player statistics. */
  players?: boolean;
}
const referee = {
  role: 'REFEREE',
  method: 'typed',
  name: 'Ref Dube',
  signedAt: '2027-04-03T15:00:00.000Z',
};
const captain = { ...referee, role: 'HOME_CAPTAIN', name: 'Cap Ncube' };
const homeTeam = { ...referee, role: 'HOME_TEAM', method: 'account', name: 'Tendai Moyo' };
const awayTeam = { ...homeTeam, role: 'AWAY_TEAM', name: 'Farai Sibanda' };
const league = { ...referee, role: 'LEAGUE', method: 'league', name: 'Chipo Admin' };
const rudo = { deviceId: 'phone-1', name: 'Rudo' };
const farai = { deviceId: 'phone-2', name: 'Farai' };
const NONE = seenResult({ homeResult: null, awayResult: null });
const won = { home: { score: 2, tries: 1 }, away: { score: 1, tries: 0 } };

/** Asks for a change of a match that is in these states, one after the other. */
function run(change: MatchChange, values: Record<string, string>, ...matches: Match[]) {
  const pack = vi.fn();
  for (const match of matches) {
    const { status = 'LIVE', revision = 1, clock = null, home = null, away = null } = match;
    const { seats = [], source = null, signOffs = [], players = false, flags = [] } = match;
    pack.mockResolvedValueOnce({
      fixture: { homeResult: home, awayResult: away },
      state: {
        status,
        revision,
        clockPhone: clock,
        seats,
        resultSource: source,
        signOffs,
        flags: [
          { id: 'settled', outcome: 'dismissed' },
          ...flags.map((id) => ({ id, outcome: 'open' })),
        ],
        lineups: { home: players ? [{ playerId: 'h1' }] : [], away: [] },
      },
    });
  }
  const make = vi.fn<(expected: ExpectedMatch) => Promise<unknown>>().mockResolvedValue({});
  const api = { scoring: { pack } } as unknown as ApiClient;
  return { make, pack, go: () => changeMatch(api, ['org', 'match'], change, values, make) };
}
const raced = () => new ApiError(409, 'fixtures.changed');

describe('changeMatch', () => {
  it('makes a change that undoes nothing unseen, based on the match as it was read', async () => {
    const { go, make } = run('save', { seen: NONE }, { revision: 7 });
    expect(await go()).toBeNull();
    expect(make.mock.calls).toEqual([[{ revision: 7 }]]);
  });

  it('asks about the scorer, takes the answer for that scorer only, and hides the phone', async () => {
    const asked = await run('save', { seen: NONE }, { clock: rudo }).go();
    expect(asked).toMatchObject({ scorers: ['Rudo'], changed: false, seen: NONE });
    expect(JSON.stringify(asked)).not.toContain('phone-1');
    const answer = { seen: NONE, confirm: asked!.confirm };
    const agreed = run('save', answer, { clock: rudo, revision: 3 });
    expect(await agreed.go()).toBeNull();
    expect(agreed.make).toHaveBeenCalledWith({ revision: 3 });
    const other = run('save', answer, { clock: farai });
    expect(await other.go()).toMatchObject({ scorers: ['Farai'] });
    expect(other.make).not.toHaveBeenCalled();
  });

  it('names each phone once, and asks again when another phone comes in or one goes', async () => {
    const both = { seats: [rudo, farai], clock: rudo };
    const asked = await run('save', { seen: NONE }, both).go();
    expect(asked).toMatchObject({ scorers: ['Rudo', 'Farai'] });
    const answer = { seen: NONE, confirm: asked!.confirm };
    expect(await run('save', answer, both).go()).toBeNull();
    // The same two people, only the clock went from one to the other.
    expect(await run('save', answer, { ...both, clock: farai }).go()).toBeNull();
    for (const seats of [[rudo], [rudo, { ...farai, deviceId: 'phone-3' }]]) {
      expect(await run('save', answer, { ...both, seats }).go()).not.toBeNull();
    }
  });

  it('a finished match keeps its seats, and nobody is said to score it', async () => {
    const done = { status: 'COMPLETED', seats: [rudo, farai] };
    expect(await run('save', { seen: NONE }, done).go()).toBeNull();
    expect(await run('clear', { seen: NONE }, done).go()).toMatchObject({ scorers: [] });
  });

  it.each(['save', 'clear'] as const)('%s: a missing "seen" was never seen', async (change) => {
    const { confirm } = (await run(change, {}, { status: 'COMPLETED', ...won }).go())!;
    for (const match of [{ status: 'COMPLETED', ...won }, { status: 'SCHEDULED' }]) {
      const { go, make } = run(change, { confirm }, match);
      expect(await go()).toMatchObject({ changed: true, scorers: [] });
      expect(make).not.toHaveBeenCalled();
    }
  });

  it('compares the whole result, not the order of its fields', async () => {
    const seen = seenResult({
      homeResult: { tries: 1, score: 2 },
      awayResult: { tries: 0, score: 1 },
    });
    expect(await run('save', { seen }, { status: 'COMPLETED', ...won }).go()).toBeNull();
    const tries = { ...won, home: { score: 2, tries: 2 } };
    expect(await run('save', { seen }, { status: 'COMPLETED', ...tries }).go()).toMatchObject({
      changed: true,
      home: { tries: 2 },
      seen: seenResult({ homeResult: tries.home, awayResult: tries.away }),
    });
  });

  describe('saving over what only the phone knew', () => {
    const seen = seenResult({ homeResult: won.home, awayResult: won.away });
    const typed = { status: 'COMPLETED', source: 'MANUAL', ...won } as const;
    const scored = { ...typed, source: 'EVENTS', players: true } as const;

    it.each([
      ['a result from the events', scored, { events: true, stats: true, signOffs: false }],
      ['signed off', { ...scored, signOffs: [captain] }, { signOffs: true, referee: false }],
      // Once: it has a sentence of its own.
      ['the referee', { ...scored, signOffs: [referee] }, { signOffs: false, referee: true }],
      ['both', { ...scored, signOffs: [captain, referee] }, { signOffs: true, referee: true }],
      ['no lineups', { ...scored, players: false }, { events: true, stats: false }],
      ['typed and signed', { ...typed, signOffs: [captain] }, { events: false, signOffs: true }],
    ] as const)('%s: asks, and names what goes', async (_, match, loses) => {
      const asked = run('save', { seen }, match as Match);
      const question = await asked.go();
      expect(question).toMatchObject({ scorers: [], changed: false, loses });
      expect(asked.make).not.toHaveBeenCalled();
      expect(JSON.stringify(question)).not.toMatch(/Dube|Ncube/);
      const agreed = run('save', { seen, confirm: question!.confirm }, match as Match);
      expect(await agreed.go()).toBeNull();
    });

    it('a typed result that nobody signed has nothing to lose', async () => {
      expect(await run('save', { seen }, { ...typed, players: true }).go()).toBeNull();
    });

    it('asks again when a sign-off came after the question', async () => {
      const { confirm } = (await run('save', { seen }, { ...scored, signOffs: [referee] }).go())!;
      const more = { ...scored, signOffs: [referee, captain] };
      expect(await run('save', { seen, confirm }, more).go()).toMatchObject({
        changed: false,
        loses: { signOffs: true },
      });
      // Also when it came between reading the match and saving.
      const late = run('save', { seen }, typed, { ...typed, signOffs: [captain] });
      late.make.mockRejectedValueOnce(raced());
      expect(await late.go()).toMatchObject({ loses: { signOffs: true } });
    });

    it('asks again when the same score was typed first and now comes from the events', async () => {
      const signed = { ...typed, signOffs: [referee] };
      const { confirm } = (await run('save', { seen }, signed).go())!;
      const now = { ...scored, signOffs: [referee] };
      expect(await run('save', { seen, confirm }, now).go()).toMatchObject({
        loses: { events: true, stats: true },
      });
    });
  });

  describe('what two teams or the league agreed to', () => {
    const seen = seenResult({ homeResult: won.home, awayResult: won.away });
    const scored = { status: 'COMPLETED', source: 'EVENTS', ...won } as const;
    const both = { ...scored, signOffs: [homeTeam, awayTeam] };

    it.each([
      ['save', 'the signatures', both, 'signed'],
      ['clear', 'the signatures', both, 'signed'],
      ['save', 'one signature', { ...scored, signOffs: [awayTeam] }, 'signed'],
      ['save', 'the confirmation', { ...scored, signOffs: [homeTeam, league] }, 'league'],
      ['clear', 'the confirmation', { ...scored, signOffs: [league] }, 'league'],
      ['abandon', 'the signatures', both, 'signed'],
      ['clear', 'nothing', scored, null],
    ] as const)('%s: %s would be lost', async (change, _, match, agreement) => {
      const asked = run(change, { seen }, match as Match);
      const question = await asked.go();
      expect(question).toMatchObject({ loses: { agreement, signOffs: false } });
      expect(asked.make).not.toHaveBeenCalled();
      expect(JSON.stringify(question)).not.toMatch(/Tendai|Farai|Chipo/);
      const agreed = run(change, { seen, confirm: question!.confirm }, match as Match);
      expect(await agreed.go()).toBeNull();
    });

    it.each(['save', 'clear', 'abandon'] as const)(
      '%s: names the signature of the referee, without the name',
      async (change) => {
        const match = { ...scored, signOffs: [referee, homeTeam] };
        const question = await run(change, { seen }, match).go();
        expect(question).toMatchObject({ loses: { referee: true, agreement: 'signed' } });
        expect(JSON.stringify(question)).not.toContain('Dube');
        const alone = await run(change, { seen }, { ...scored, signOffs: [referee] }).go();
        expect(alone).toMatchObject({ loses: { referee: true, agreement: null } });
        const without = await run(change, { seen }, { ...scored, signOffs: [captain] }).go();
        expect(without?.loses.referee ?? false).toBe(false);
      },
    );

    it.each(['save', 'clear', 'abandon'] as const)(
      '%s: says how many disagreements are open, and asks again when there is another',
      async (change) => {
        const match = { status: 'LIVE', flags: ['f1', 'f2'] };
        const question = await run(change, { seen: NONE }, match).go();
        expect(question).toMatchObject({ openFlags: 2 });
        const answer = { seen: NONE, confirm: question!.confirm };
        expect(await run(change, answer, match).go()).toBeNull();
        const other = run(change, answer, { ...match, flags: ['f1', 'f3'] });
        expect(await other.go()).toMatchObject({ openFlags: 2 });
        expect(other.make).not.toHaveBeenCalled();
      },
    );

    it.each(['save', 'clear'] as const)(
      '%s: asks again after another signature',
      async (change) => {
        const one = { ...scored, signOffs: [homeTeam] };
        const { confirm } = (await run(change, { seen }, one).go())!;
        expect(await run(change, { seen, confirm }, both).go()).not.toBeNull();
      },
    );
  });

  it('clearing always asks, and names a phone that is back on a finished match', async () => {
    const seen = seenResult({ homeResult: won.home, awayResult: won.away });
    const done = { status: 'COMPLETED', ...won };
    const asked = await run('clear', { seen }, done).go();
    expect(asked).toMatchObject({ scorers: [], changed: false });
    expect(await run('clear', { seen, confirm: asked!.confirm }, done).go()).toBeNull();
    expect(
      await run('clear', { seen, confirm: asked!.confirm }, { ...done, clock: rudo }).go(),
    ).toMatchObject({ scorers: ['Rudo'] });
    // Saving over a finished match only depends on the result.
    expect(await run('save', { seen }, { ...done, clock: rudo }).go()).toBeNull();
  });

  it('abandoning asks only while a phone scores', async () => {
    expect(await run('abandon', {}, { status: 'SCHEDULED' }).go()).toBeNull();
    expect(await run('abandon', {}, { clock: rudo }).go()).toMatchObject({ scorers: ['Rudo'] });
  });

  it('reads and asks again when the match changed between the check and the change', async () => {
    const { go, make } = run('abandon', {}, { status: 'SCHEDULED' }, { clock: rudo });
    make.mockRejectedValueOnce(raced());
    expect(await go()).toMatchObject({ scorers: ['Rudo'] });
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('goes on when that changed nothing the person must know, but not for ever', async () => {
    const once = run('save', { seen: NONE }, { revision: 1 }, { revision: 2 });
    once.make.mockRejectedValueOnce(raced());
    expect(await once.go()).toBeNull();
    expect(once.make.mock.calls.map(([expected]) => expected.revision)).toEqual([1, 2]);
    const busy = run('save', { seen: NONE }, {}, {}, {}, {});
    busy.make.mockRejectedValue(raced());
    await expect(busy.go()).rejects.toThrow('fixtures.changed');
    expect(busy.make).toHaveBeenCalledTimes(3);
  });

  it('passes on any other refusal', async () => {
    const { go, make } = run('save', { seen: NONE }, {});
    make.mockRejectedValueOnce(new ApiError(400, 'results.drawNotAllowed'));
    await expect(go()).rejects.toThrow('results.drawNotAllowed');
  });
});
