import { describe, expect, it } from 'vitest';
import { roundRobin, type RoundRobinFixture } from '../src';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `t${i + 1}`);
const pairKey = (a: string, b: string): string => [a, b].sort().join('|');

/** A team's longest unbroken run of home games or of away games, in round order. */
function longestRun(fixtures: RoundRobinFixture[], team: string): number {
  const venues = fixtures
    .filter((x) => x.homeTeamId === team || x.awayTeamId === team)
    .sort((a, b) => a.round - b.round)
    .map((x) => x.homeTeamId === team);
  let longest = 0;
  let run = 0;
  venues.forEach((home, i) => {
    run = i > 0 && home === venues[i - 1] ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  return longest;
}

describe('roundRobin named cases', () => {
  it('4 teams single: 3 rounds x 2 fixtures, every pair once', () => {
    const f = roundRobin(ids(4), { doubleRound: false });
    expect(f).toHaveLength(6);
    for (let r = 1; r <= 3; r++) expect(f.filter((x) => x.round === r)).toHaveLength(2);
    expect(new Set(f.map((x) => pairKey(x.homeTeamId, x.awayTeamId))).size).toBe(6);
  });

  it('5 teams single: 5 rounds x 2 fixtures, one bye each', () => {
    const f = roundRobin(ids(5), { doubleRound: false });
    for (let r = 1; r <= 5; r++) {
      const round = f.filter((x) => x.round === r);
      expect(round).toHaveLength(2);
      const seen = round.flatMap((x) => [x.homeTeamId, x.awayTeamId]);
      expect(new Set(seen).size).toBe(4);
    }
    for (const t of ids(5)) {
      const rounds = new Set(f.filter((x) => x.homeTeamId === t || x.awayTeamId === t).map((x) => x.round));
      expect(rounds.size).toBe(4);
    }
  });

  it('6 teams double: 10 rounds, each ordered pair once, 5 home each', () => {
    const f = roundRobin(ids(6), { doubleRound: true });
    expect(Math.max(...f.map((x) => x.round))).toBe(10);
    expect(new Set(f.map((x) => `${x.homeTeamId}>${x.awayTeamId}`)).size).toBe(30);
    for (const t of ids(6)) expect(f.filter((x) => x.homeTeamId === t)).toHaveLength(5);
  });

  it('throws on fewer than 2 teams and duplicates', () => {
    expect(() => roundRobin(['a'], { doubleRound: false })).toThrow(RangeError);
    expect(() => roundRobin([], { doubleRound: false })).toThrow(RangeError);
    expect(() => roundRobin(['a', 'b', 'a'], { doubleRound: false })).toThrow(RangeError);
  });

  it('is deterministic', () => {
    expect(roundRobin(ids(7), { doubleRound: true })).toEqual(roundRobin(ids(7), { doubleRound: true }));
  });

  it('does not mutate input', () => {
    const input = ids(5);
    roundRobin(input, { doubleRound: true });
    expect(input).toEqual(ids(5));
  });
});

describe.each(Array.from({ length: 19 }, (_, i) => i + 2))('roundRobin properties, n=%i', (n) => {
  const teams = ids(n);
  const rounds = n % 2 === 0 ? n - 1 : n;
  const single = roundRobin(teams, { doubleRound: false });

  it('every pair once, no team twice per round, rounds 1..R without gaps', () => {
    expect(single).toHaveLength((n * (n - 1)) / 2);
    expect(new Set(single.map((x) => pairKey(x.homeTeamId, x.awayTeamId))).size).toBe(single.length);
    expect(new Set(single.map((x) => x.round))).toEqual(new Set(Array.from({ length: rounds }, (_, i) => i + 1)));
    for (let r = 1; r <= rounds; r++) {
      const seen = single.filter((x) => x.round === r).flatMap((x) => [x.homeTeamId, x.awayTeamId]);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBe(n % 2 === 0 ? n : n - 1);
    }
    for (const x of single) expect(x.homeTeamId).not.toBe(x.awayTeamId);
  });

  it('one bye per team when odd', () => {
    if (n % 2 === 0) return;
    for (const t of teams) {
      const played = new Set(single.filter((x) => x.homeTeamId === t || x.awayTeamId === t).map((x) => x.round));
      expect(played.size).toBe(n - 1);
    }
  });

  it('home/away balanced within 1 (exactly equal when odd)', () => {
    for (const t of teams) {
      const home = single.filter((x) => x.homeTeamId === t).length;
      const away = single.filter((x) => x.awayTeamId === t).length;
      expect(Math.abs(home - away)).toBeLessThanOrEqual(1);
      if (n % 2 === 1) expect(home).toBe(away);
    }
  });

  it('double round: second cycle offset and swapped', () => {
    const d = roundRobin(teams, { doubleRound: true });
    expect(d).toHaveLength(single.length * 2);
    expect(d.slice(0, single.length)).toEqual(single);
    expect(d.slice(single.length)).toEqual(
      single.map((x) => ({ round: x.round + rounds, homeTeamId: x.awayTeamId, awayTeamId: x.homeTeamId })),
    );
    expect(new Set(d.map((x) => `${x.homeTeamId}>${x.awayTeamId}`)).size).toBe(n * (n - 1));
  });

  // A bye is not a match, so it does not break a run.
  it('home/away alternates: runs of at most 2 in a cycle, 3 across the halfway point', () => {
    const d = roundRobin(teams, { doubleRound: true });
    for (const t of teams) {
      expect(longestRun(single, t)).toBeLessThanOrEqual(2);
      expect(longestRun(d.filter((x) => x.round > rounds), t)).toBeLessThanOrEqual(2);
      expect(longestRun(d, t)).toBeLessThanOrEqual(3);
    }
  });
});
