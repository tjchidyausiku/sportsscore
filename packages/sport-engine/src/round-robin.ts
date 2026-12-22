export interface RoundRobinFixture {
  round: number;
  homeTeamId: string;
  awayTeamId: string;
}

/**
 * Circle-method round-robin. Input order is the seed; output is deterministic.
 *
 * Teams are placed on a ring of odd size k (k = n when n is odd, otherwise n - 1,
 * with the last team held outside the ring). In round r (0-based) ring slots i and j
 * meet when i + j = r (mod k); the slot with 2i = r (mod k) sits out. With n odd that
 * slot is the bye; with n even it plays the outside team. A ring team hosts the
 * (k - 1) / 2 teams that follow it on the ring, so ring-vs-ring home and away counts
 * are exactly equal; the one extra game per ring team (vs the outside team) and the
 * outside team's alternating home/away keep every team within 1.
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
  const half = (k - 1) / 2;
  const outside = odd ? undefined : teamIds[n - 1];

  const first: RoundRobinFixture[] = [];
  for (let r = 0; r < k; r++) {
    for (let i = 0; i < k; i++) {
      const j = (((r - i) % k) + k) % k;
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
      const iHosts = (j - i + k) % k <= half;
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
