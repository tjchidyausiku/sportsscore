import type { Translator } from '@ss/i18n';
import type { TeamView } from '@ss/sdk';

type NamedTeam = Pick<TeamView, 'id' | 'name' | 'gender' | 'ageGroup'>;

/** What tells two teams of one sport and name apart: gender, and age group if any ("Men · U19"). */
export function teamDetail(team: Pick<TeamView, 'gender' | 'ageGroup'>, t: Translator): string {
  return [t(`teams.gender.${team.gender}`), team.ageGroup].filter(Boolean).join(' · ');
}

/** The name with its detail, for places that hold plain text only: "Dynamos (Men · U19)". */
export function fullTeamName(team: NamedTeam, t: Translator): string {
  return t('teams.nameWithDetail', { name: team.name, detail: teamDetail(team, t) });
}

/** Each team's label by id: its name, with the detail when another team of the list has that name. */
export function teamLabels(teams: readonly NamedTeam[], t: Translator): Map<string, string> {
  const unique = new Map(teams.map((team) => [team.id, team]));
  const uses = new Map<string, number>();
  for (const { name } of unique.values()) uses.set(name, (uses.get(name) ?? 0) + 1);
  return new Map(
    [...unique.values()].map((team) => [
      team.id,
      (uses.get(team.name) ?? 0) > 1 ? fullTeamName(team, t) : team.name,
    ]),
  );
}
