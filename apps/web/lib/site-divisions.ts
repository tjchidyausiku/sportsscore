import type { PublicCompetition, PublicDivision, PublicSeason } from '@ss/sdk';

export interface DivisionChoice {
  division: PublicDivision;
  season: PublicSeason;
  competition: PublicCompetition;
}

/** Every division with its season and competition, in the API's order. */
export function allDivisions(competitions: readonly PublicCompetition[]): DivisionChoice[] {
  return competitions.flatMap((competition) =>
    competition.seasons.flatMap((season) =>
      season.divisions.map((division) => ({ division, season, competition })),
    ),
  );
}

/** Those of each competition's current season. */
export function currentDivisions(competitions: readonly PublicCompetition[]): DivisionChoice[] {
  return allDivisions(competitions).filter(({ season }) => season.current);
}
