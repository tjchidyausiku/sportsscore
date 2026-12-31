import type { Translator } from '@ss/i18n';
import type { PublicStandings, StandingsTables } from '@ss/sdk';
import { formatValue } from '@/lib/table';
import { teamLabels } from '@/lib/team-names';
import { TeamName } from './TeamName';

const POINTS = 'PTS';
/** Matches played and points: what a compact table keeps of a sport's columns. */
const COMPACT_COLUMNS = ['P', POINTS];

/**
 * The organisers' changes to each team, one text per column: "3 points deducted",
 * or the amount and the column's name. Changes that cancel out are not shown.
 */
function adjustmentTexts(standings: PublicStandings, t: Translator): Map<string, string[]> {
  const texts = new Map<string, string[]>();
  for (const { id } of standings.teams) {
    const own = standings.adjustments.filter((a) => a.teamId === id);
    const lines = standings.columns.flatMap((column) => {
      const sum = own.filter((a) => a.column === column.key).reduce((n, a) => n + a.delta, 0);
      if (sum === 0) return [];
      const count = Math.abs(sum);
      if (column.key !== POINTS) {
        const amount = `${sum > 0 ? '+' : '−'}${count}`;
        return [t('public.columnChanged', { amount, column: t(column.labelKey) })];
      }
      const change = sum > 0 ? 'Added' : 'Deducted';
      return [t(`public.${count === 1 ? 'point' : 'points'}${change}`, { count })];
    });
    if (lines.length > 0) texts.set(id, lines);
  }
  return texts;
}

/**
 * A division's table. `compact` fits the narrowest phone; the full one has short
 * headings, explained below it, and scrolls sideways in its own box.
 */
export function StandingsTable({
  standings,
  view,
  compact = false,
  linked,
  t,
}: {
  standings: PublicStandings;
  view: keyof StandingsTables;
  compact?: boolean;
  /** Ids of the teams whose name links to their page. */
  linked?: ReadonlySet<string>;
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
  // The home and away tables do not count them.
  const adjusted = view === 'overall' ? adjustmentTexts(standings, t) : null;
  const caption = t('public.tableOf', {
    competition: division.competitionName,
    season: division.seasonName,
    division: division.name,
    view: t(`standings.${view}`),
  });
  // Points stay in sight on a phone, while the other columns scroll below them.
  const pinned = (key: string) =>
    !compact && key === POINTS && columns.at(-1)?.key === POINTS
      ? 'sticky right-0 bg-white before:absolute before:inset-y-0 before:left-0 before:w-px before:bg-slate-300 sm:before:hidden'
      : '';
  const pad = compact ? 'px-1.5 py-2' : 'px-2 py-2 sm:px-3';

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
            <th key={column.key} scope="col" className={`text-right ${pinned(column.key)} ${pad}`}>
              {compact ? (
                t(column.labelKey)
              ) : (
                <>
                  <span aria-hidden="true">{column.key}</span>
                  <span className="sr-only">{t(column.labelKey)}</span>
                </>
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200">
        {rows.map((row) => (
          <tr key={row.teamId}>
            <td className={`tabular-nums ${pad}`}>{row.position}</td>
            <th scope="row" className={`font-semibold ${compact ? '' : 'min-w-40'} ${pad}`}>
              <TeamName
                team={teamOf.get(row.teamId) ?? { name: row.teamName, logoUrl: null }}
                label={names.get(row.teamId)}
                href={
                  linked?.has(row.teamId) ? `/teams/${encodeURIComponent(row.teamId)}` : undefined
                }
              />
              {adjusted?.get(row.teamId)?.map((text) => (
                <span key={text} className="mt-1 block text-xs font-normal text-slate-600">
                  {text}
                </span>
              ))}
            </th>
            {columns.map((column) => (
              <td
                key={column.key}
                className={`text-right tabular-nums ${column.key === POINTS ? 'font-bold' : ''} ${pinned(column.key)} ${pad}`}
              >
                {formatValue(row.values[column.key], column.format)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
  // Not in an answer from before the field was added.
  const note = standings.includesProvisional ? (
    <p className={`text-xs text-slate-600 ${compact ? 'mt-2' : ''}`}>
      {t('public.includesProvisional')}
    </p>
  ) : null;
  if (compact) {
    return (
      <>
        {table}
        {note}
      </>
    );
  }
  return (
    <>
      {/* Focusable, so that a keyboard can scroll it. Relative, or the hidden column
          names, which are positioned, would widen the page. */}
      <div role="region" aria-label={caption} tabIndex={0} className="relative overflow-x-auto">
        {table}
      </div>
      <p aria-hidden="true" className="text-xs text-slate-600">
        {columns.map((column) => `${column.key}: ${t(column.labelKey)}`).join(' · ')}
      </p>
      {note}
    </>
  );
}
