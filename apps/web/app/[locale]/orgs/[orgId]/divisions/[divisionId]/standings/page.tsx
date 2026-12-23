import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { FieldsForm } from '@/components/FieldsForm';
import { StandingsRefresher } from '@/components/StandingsRefresher';
import { serverApi } from '@/lib/api';
import { loadDivision } from '@/lib/competitions';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { effectiveConfig, formatValue } from '@/lib/table';
import { fullTeamName, teamLabels } from '@/lib/team-names';
import { canManage, loadOrg } from '@/lib/workspace';
import { addAdjustment } from '../../actions';

const TABS = ['overall', 'home', 'away'] as const;
type Tab = (typeof TABS)[number];

const isTab = (value: string | undefined): value is Tab =>
  (TABS as readonly (string | undefined)[]).includes(value);

/** A streak such as `W3` as its translated letter and count. */
function streakText(streak: string, t: (key: string) => string): string {
  const match = /^([WDL])(\d+)$/.exec(streak);
  return match ? `${t(`standings.outcome.${match[1]}`)}${match[2]}` : streak;
}

export default async function StandingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; divisionId: string }>;
  searchParams: Promise<{ table?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, divisionId } = await params;
  const org = await loadOrg(locale, orgId);
  const manage = canManage(org.roles);
  const requested = (await searchParams).table;
  const tab: Tab = typeof requested === 'string' && isTab(requested) ? requested : 'overall';
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { division, season, competition } = await loadDivision(api, locale, org.id, divisionId);
  const [standings, adjustments, entries, sports] = await orLogin(locale, () =>
    Promise.all([
      api.standings.get(org.id, division.id),
      api.standings.adjustments(org.id, division.id),
      api.competitions.entries(org.id, division.id),
      api.sports.list(),
    ]),
  );
  const sport = sports.find((s) => s.key === competition.sport);
  const columns = sport ? effectiveConfig(season, sport).columns : [];
  const rows = standings.tables?.[tab] ?? [];
  const teamName = teamLabels(entries, t);
  const columnLabel = new Map(columns.map((c) => [c.key, t(c.labelKey)]));
  const sumColumns = columns.filter((c) => c.kind === 'sum');

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name, href: `${base}/seasons/${season.id}` },
          { label: division.name, href: `${base}/divisions/${division.id}` },
          { label: t('standings.title') },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">{t('standings.title')}</h2>
        {manage && (
          <Link className="btn-secondary" href={`${base}/seasons/${season.id}/table`}>
            {t('tableSettings.title')}
          </Link>
        )}
      </div>

      {standings.stale && <StandingsRefresher locale={locale} />}

      <nav aria-label={t('standings.view')} className="flex gap-4 text-sm">
        {TABS.map((key) => (
          <Link
            key={key}
            href={`${base}/divisions/${division.id}/standings${key === 'overall' ? '' : `?table=${key}`}`}
            aria-current={key === tab ? 'page' : undefined}
            className={
              key === tab
                ? 'border-b-2 border-emerald-700 py-1 font-semibold text-emerald-900'
                : 'border-b-2 border-transparent py-1 text-slate-600 hover:text-slate-900'
            }
          >
            {t(`standings.${key}`)}
          </Link>
        ))}
      </nav>

      {standings.tables === null ? (
        <p className="text-slate-600">{t('standings.noTable')}</p>
      ) : rows.length === 0 ? (
        <p className="text-slate-600">{t('standings.empty')}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{t(`standings.${tab}`)}</caption>
            <thead className="bg-slate-50 text-slate-700">
              <tr>
                <th scope="col" className="px-3 py-2">
                  {t('standings.position')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('standings.team')}
                </th>
                {columns.map((column) => (
                  <th key={column.key} scope="col" className="px-3 py-2">
                    {t(column.labelKey)}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2">
                  {t('standings.form')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('standings.streak')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.teamId}>
                  <td className="px-3 py-2">{row.position}</td>
                  <th scope="row" className="px-3 py-2 font-medium">
                    {teamName.get(row.teamId) ?? row.teamName}
                  </th>
                  {columns.map((column) => (
                    <td key={column.key} className="px-3 py-2">
                      {formatValue(row.values[column.key], column.format)}
                    </td>
                  ))}
                  <td className="px-3 py-2">
                    <span className="flex gap-1">
                      {row.form.map((outcome, i) => (
                        <span
                          // Newest first, so the index is the identity.
                          key={i}
                          className={`rounded px-1.5 text-xs font-semibold ${
                            outcome === 'W'
                              ? 'bg-emerald-100 text-emerald-900'
                              : outcome === 'L'
                                ? 'bg-red-100 text-red-900'
                                : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {t(`standings.outcome.${outcome}`)}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="px-3 py-2">{streakText(row.streak, t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex max-w-2xl flex-col gap-3">
        <h3 id="adjustments-heading" className="font-medium">
          {t('standings.adjustments')}
        </h3>
        {adjustments.length === 0 ? (
          <p className="text-slate-600">{t('standings.noAdjustments')}</p>
        ) : (
          <ul
            aria-labelledby="adjustments-heading"
            className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
          >
            {adjustments.map((adjustment) => (
              <li key={adjustment.id} className="px-4 py-3 text-sm">
                {t('standings.adjustmentLine', {
                  team: teamName.get(adjustment.teamId) ?? adjustment.teamId,
                  delta: adjustment.delta > 0 ? `+${adjustment.delta}` : adjustment.delta,
                  column: columnLabel.get(adjustment.column) ?? adjustment.column,
                  reason: adjustment.reason,
                })}
              </li>
            ))}
          </ul>
        )}
        {manage && sumColumns.length > 0 && entries.length > 0 && (
          <div className="mt-2 max-w-md">
            <FieldsForm
              locale={locale}
              action={addAdjustment.bind(null, locale, org.id, division.id)}
              label={t('standings.addAdjustment')}
              submitLabel={t('standings.addAdjustment')}
              fields={[
                {
                  kind: 'select',
                  name: 'teamId',
                  label: t('standings.team'),
                  options: entries.map((team) => ({
                    value: team.id,
                    label: fullTeamName(team, t),
                  })),
                },
                {
                  kind: 'select',
                  name: 'column',
                  label: t('standings.column'),
                  options: sumColumns.map((c) => ({ value: c.key, label: t(c.labelKey) })),
                },
                { kind: 'number', name: 'delta', label: t('standings.delta') },
                { kind: 'text', name: 'reason', label: t('standings.reason'), maxLength: 200 },
              ]}
            />
          </div>
        )}
      </div>
    </section>
  );
}
