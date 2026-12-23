import type { Translator } from '@ss/i18n';
import type { PublicStandings, StandingsTables } from '@ss/sdk';
import { formatValue } from '@/lib/table';
import { teamLabels } from '@/lib/team-names';
import { TeamName } from './TeamName';

/** Matches played and points: what a compact table keeps of a sport's columns. */
const COMPACT_COLUMNS = ['P', 'PTS'];

/** A division's table. `compact` fits the narrowest phone; the full one scrolls sideways in its own box. */
export function StandingsTable({
  standings,
  view,
  compact = false,
  t,
}: {
  standings: PublicStandings;
  view: keyof StandingsTables;
  compact?: boolean;
  t: Translator;
}) {
  const { division, tables, teams } = standings;
  const rows = tables?.[view] ?? [];
  if (rows.length === 0) {
    return <p className="text-slate-600">{t(tables ? 'standings.empty' : 'standings.noTable')}</p>;
  }
  const columns = compact
    ? standings.columns.filter((c) => COMPACT_COLUMNS.includes(c.key))
    : standings.columns;
  const names = teamLabels(teams, t);
  const teamOf = new Map(teams.map((team) => [team.id, team]));
  const caption = t('public.tableOf', {
    competition: division.competitionName,
    season: division.seasonName,
    division: division.name,
    view: t(`standings.${view}`),
  });
  const pad = compact ? 'px-1.5 py-2' : 'px-3 py-2';

  const table = (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead className="border-b border-slate-300 align-bottom text-xs text-slate-600">
        <tr>
          <th scope="col" className={pad}>
            {t('standings.position')}
          </th>
          <th scope="col" className={`w-full ${pad}`}>
            {t('standings.team')}
          </th>
          {columns.map((column) => (
            <th key={column.key} scope="col" className={`text-right ${pad}`}>
              {t(column.labelKey)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200">
        {rows.map((row) => (
          <tr key={row.teamId}>
            <td className={`tabular-nums ${pad}`}>{row.position}</td>
            <th scope="row" className={`font-semibold ${compact ? '' : 'min-w-44'} ${pad}`}>
              <TeamName
                team={teamOf.get(row.teamId) ?? { name: row.teamName, logoUrl: null }}
                label={names.get(row.teamId)}
              />
            </th>
            {columns.map((column) => (
              <td
                key={column.key}
                className={`text-right tabular-nums ${column.key === 'PTS' ? 'font-bold' : ''} ${pad}`}
              >
                {formatValue(row.values[column.key], column.format)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
  if (compact) return table;
  return (
    // Focusable, so that a keyboard can scroll it.
    <div role="region" aria-label={caption} tabIndex={0} className="overflow-x-auto">
      {table}
    </div>
  );
}
