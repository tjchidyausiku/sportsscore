import { ApiError, type ApiClient, type ExpectedMatch, type SideResult } from '@ss/sdk';
import { describe, expect, it, vi } from 'vitest';
import { changeMatch, type MatchChange } from '../lib/match-guard';
import { seenResult } from '../lib/seen-result';

interface Match {
  status?: string;
  revision?: number;
  holder?: { deviceId: string; name: string } | null;
  home?: SideResult | null;
  away?: SideResult | null;
  source?: 'EVENTS' | 'MANUAL' | null;
  signOffs?: { role: string; name: string; signedAt: string }[];
  /** Whether somebody was in a lineup, so that there are player statistics. */
  players?: boolean;
}
const referee = { role: 'REFEREE', name: 'Ref Dube', signedAt: '2027-04-03T15:00:00.000Z' };
const captain = { ...referee, role: 'HOME_CAPTAIN', name: 'Cap Ncube' };
const rudo = { deviceId: 'phone-1', name: 'Rudo' };
const farai = { deviceId: 'phone-2', name: 'Farai' };
const NONE = seenResult({ homeResult: null, awayResult: null });
const won = { home: { score: 2, tries: 1 }, away: { score: 1, tries: 0 } };

/** Asks for a change of a match that is in these states, one after the other. */
function run(change: MatchChange, values: Record<string, string>, ...matches: Match[]) {
  const pack = vi.fn();
  for (const match of matches) {
    const { status = 'LIVE', revision = 1, holder = null, home = null, away = null } = match;
    const { source = null, signOffs = [], players = false } = match;
    pack.mockResolvedValueOnce({
      fixture: { homeResult: home, awayResult: away },
      state: {
        status,
        revision,
        holder,
        resultSource: source,
        signOffs,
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
    expect(make.mock.calls).toEqual([[{ revision: 7, holder: null }]]);
  });

  it('asks about the scorer, takes the answer for that scorer only, and hides the phone', async () => {
    const asked = await run('save', { seen: NONE }, { holder: rudo }).go();
    expect(asked).toMatchObject({ scorer: 'Rudo', changed: false, seen: NONE });
    expect(JSON.stringify(asked)).not.toContain('phone-1');
    const answer = { seen: NONE, confirm: asked!.confirm };
    const agreed = run('save', answer, { holder: rudo, revision: 3 });
    expect(await agreed.go()).toBeNull();
    expect(agreed.make).toHaveBeenCalledWith({ revision: 3, holder: 'phone-1' });
    const other = run('save', answer, { holder: farai });
    expect(await other.go()).toMatchObject({ scorer: 'Farai' });
    expect(other.make).not.toHaveBeenCalled();
  });

  it.each(['save', 'clear'] as const)('%s: a missing "seen" was never seen', async (change) => {
    const { confirm } = (await run(change, {}, { status: 'COMPLETED', ...won }).go())!;
    for (const match of [{ status: 'COMPLETED', ...won }, { status: 'SCHEDULED' }]) {
      const { go, make } = run(change, { confirm }, match);
      expect(await go()).toMatchObject({ changed: true, scorer: null });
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
      ['signed off', { ...scored, signOffs: [referee] }, { stats: true, signOffs: true }],
      ['no lineups', { ...scored, players: false }, { events: true, stats: false }],
      ['typed and signed', { ...typed, signOffs: [referee] }, { events: false, signOffs: true }],
    ] as const)('%s: asks, and names what goes', async (_, match, loses) => {
      const asked = run('save', { seen }, match as Match);
      const question = await asked.go();
      expect(question).toMatchObject({ scorer: null, changed: false, loses });
      expect(asked.make).not.toHaveBeenCalled();
      expect(JSON.stringify(question)).not.toContain('Ref Dube');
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
      const late = run('save', { seen }, typed, { ...typed, signOffs: [referee] });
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

  it('clearing always asks, and names a phone that is back on a finished match', async () => {
    const seen = seenResult({ homeResult: won.home, awayResult: won.away });
    const done = { status: 'COMPLETED', ...won };
    const asked = await run('clear', { seen }, done).go();
    expect(asked).toMatchObject({ scorer: null, changed: false });
    expect(await run('clear', { seen, confirm: asked!.confirm }, done).go()).toBeNull();
    expect(
      await run('clear', { seen, confirm: asked!.confirm }, { ...done, holder: rudo }).go(),
    ).toMatchObject({ scorer: 'Rudo' });
    // Saving over a finished match only depends on the result.
    expect(await run('save', { seen }, { ...done, holder: rudo }).go()).toBeNull();
  });

  it('abandoning asks only while a phone scores', async () => {
    expect(await run('abandon', {}, { status: 'SCHEDULED' }).go()).toBeNull();
    expect(await run('abandon', {}, { holder: rudo }).go()).toMatchObject({ scorer: 'Rudo' });
  });

  it('reads and asks again when the match changed between the check and the change', async () => {
    const { go, make } = run('abandon', {}, { status: 'SCHEDULED' }, { holder: rudo });
    make.mockRejectedValueOnce(raced());
    expect(await go()).toMatchObject({ scorer: 'Rudo' });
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
