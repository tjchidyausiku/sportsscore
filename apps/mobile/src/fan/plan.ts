import type { Follow, PublicCompetition, PublicFixture } from '@ss/sdk';
import type { Filter } from './keys';

/** What is followed of one organisation. */
export interface Targets {
  teams: string[];
  competitions: string[];
  fixtures: string[];
}

export function targetsBySite(follows: readonly Follow[]): Map<string, Targets> {
  const sites = new Map<string, Targets>();
  for (const { slug, kind, targetId } of follows) {
    const own = sites.get(slug) ?? { teams: [], competitions: [], fixtures: [] };
    sites.set(slug, own);
    if (kind === 'TEAM') own.teams.push(targetId);
    else if (kind === 'COMPETITION') own.competitions.push(targetId);
    else own.fixtures.push(targetId);
  }
  return sites;
}

/** Up to so many lists are asked for by team or division; beyond that all matches at once. */
const FEW = 2;

export interface Plan {
  /** The lists to ask for: each twice, what is coming and what is over. Empty: none. */
  filters: Filter[];
  /** The teams and divisions by themselves, for when one list of everything is too short. */
  each: { filter: Filter; has: (fixture: PublicFixture) => boolean }[];
  /** Whether a match is of something that is followed. */
  wants: (fixture: PublicFixture) => boolean;
}

/** How to get the matches of what is followed of one organisation, in few requests. */
export function plan(
  targets: Targets,
  competitions: readonly PublicCompetition[],
  now: Date,
): Plan {
  const today = now.toISOString().slice(0, 10);
  const divisions = competitions
    .filter(({ id }) => targets.competitions.includes(id))
    .flatMap(({ seasons }) => seasons)
    .filter((season) => season.current || season.endsOn >= today)
    .flatMap((season) => season.divisions.map(({ id }) => id));
  const each: Plan['each'] = [
    ...targets.teams.map((teamId) => ({
      filter: { teamId },
      has: ({ home, away }: PublicFixture) => home.id === teamId || away.id === teamId,
    })),
    ...divisions.map((divisionId) => ({
      filter: { divisionId },
      has: (fixture: PublicFixture) => fixture.divisionId === divisionId,
    })),
  ];
  return {
    filters: each.length <= FEW ? each.map(({ filter }) => filter) : [{}],
    each,
    wants: (fixture) =>
      targets.fixtures.includes(fixture.id) || each.some(({ has }) => has(fixture)),
  };
}
