export interface RoundRobinFixture {
  round: number;
  homeTeamId: string;
  awayTeamId: string;
}

/**
 * Circle-method round-robin. Input order is the seed; output is deterministic.
 *
 * Teams are placed on a ring of odd size k (k = n when n is odd, otherwise n - 1,
 * with the last team held outside the ring). Round r (0-based) is centred on ring slot
 * r: the slots r + s and r - s (mod k) meet, for s = 1 .. (k - 1) / 2. Slot r itself has
 * the bye when n is odd, and plays the outside team when n is even.
 *
 * Home and away: slot r + s hosts when s is odd, slot r - s when s is even. Seen from one
 * ring team, its distance from the centre falls by one every round and it hosts exactly
 * when that distance (mod k) is odd, so its ring games strictly alternate, also across
 * its bye. The game against the outside team, which itself alternates, can extend that by
 * one: at most 2 home or 2 away games in a row per cycle, and at most 3 where the second
 * cycle (the first with home and away swapped) begins. Home and away counts are equal
 * when n is odd and differ by 1 when n is even.
 */
export function roundRobin(
  teamIds: string[],
  opts: { doubleRound: boolean },
): RoundRobinFixture[] {
  const n = teamIds.length;
  if (n < 2) throw new RangeError('roundRobin needs at least 2 teams');
  if (new Set(teamIds).size !== n) throw new RangeError('roundRobin team ids must be unique');

  const odd = n % 2 === 1;
  const k = odd ? n : n - 1;
  const outside = odd ? undefined : teamIds[n - 1];

  const first: RoundRobinFixture[] = [];
  for (let r = 0; r < k; r++) {
    for (let i = 0; i < k; i++) {
      const j = (2 * r - i + 2 * k) % k;
      if (j < i) continue;
      const a = teamIds[i] as string;
      if (j === i) {
        if (outside === undefined) continue; // bye
        // Alternate on the round so the outside team stays balanced.
        first.push(
          r % 2 === 0
            ? { round: r + 1, homeTeamId: outside, awayTeamId: a }
            : { round: r + 1, homeTeamId: a, awayTeamId: outside },
        );
        continue;
      }
      const b = teamIds[j] as string;
      // Distance of slot i from the centre going round the ring: odd means it hosts.
      const iHosts = ((i - r + k) % k) % 2 === 1;
      first.push({
        round: r + 1,
        homeTeamId: iHosts ? a : b,
        awayTeamId: iHosts ? b : a,
      });
    }
  }

  if (!opts.doubleRound) return first;
  return [
    ...first,
    ...first.map((f) => ({ round: f.round + k, homeTeamId: f.awayTeamId, awayTeamId: f.homeTeamId })),
  ];
}
