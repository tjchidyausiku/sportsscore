import Link from 'next/link';
import { Breadcrumb } from '@/components/Breadcrumb';
import { EntriesForm } from '@/components/EntriesForm';
import { FieldsForm } from '@/components/FieldsForm';
import { serverApi } from '@/lib/api';
import { loadDivision } from '@/lib/competitions';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { teamDetail } from '@/lib/team-names';
import { canManage, loadOrg } from '@/lib/workspace';
import { generateFixtures, saveEntries } from '../actions';

export default async function DivisionPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; divisionId: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, divisionId } = await params;
  const org = await loadOrg(locale, orgId);
  const manage = canManage(org.roles);
  const saved = (await searchParams).saved === '1';
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { division, season, competition } = await loadDivision(api, locale, org.id, divisionId);
  const [entries, sportTeams, firstFixture] = await orLogin(locale, () =>
    Promise.all([
      api.competitions.entries(org.id, division.id),
      manage ? api.teams.list(org.id, { sport: competition.sport }) : Promise.resolve([]),
      api.fixtures.list(org.id, division.id, { limit: 1 }),
    ]),
  );

  // Everything the form posts is a whole new list, so it must show every team that is
  // entered now, archived ones included, besides the active teams that could be added.
  const entered = new Set(entries.map((team) => team.id));
  const choices = [...new Map([...sportTeams, ...entries].map((team) => [team.id, team])).values()]
    .map((team) => ({
      id: team.id,
      name: team.name,
      detail: teamDetail(team, t),
      entered: entered.has(team.id),
      archived: team.archivedAt !== null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name, href: `${base}/seasons/${season.id}` },
          { label: division.name },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">{division.name}</h2>
        <div className="flex gap-3">
          <Link className="btn-secondary" href={`${base}/divisions/${division.id}/fixtures`}>
            {t('divisions.fixtures')}
          </Link>
          <Link className="btn-secondary" href={`${base}/divisions/${division.id}/standings`}>
            {t('divisions.standings')}
          </Link>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="font-medium">{t('divisions.teams')}</h3>
        {manage ? (
          <EntriesForm
            locale={locale}
            action={saveEntries.bind(null, locale, org.id, division.id)}
            label={t('divisions.teamsForm')}
            empty={t('divisions.noTeams')}
            teams={choices}
            saved={saved}
          />
        ) : entries.length === 0 ? (
          <p className="text-slate-600">{t('divisions.noEntries')}</p>
        ) : (
          <ul className="grid gap-2 text-sm sm:grid-cols-2">
            {entries.map((team) => (
              <li key={team.id}>
                {team.name} <span className="text-slate-500">{teamDetail(team, t)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {manage && firstFixture.items.length === 0 && (
        <div className="max-w-md">
          <h3 className="mb-3 font-medium">{t('fixtures.generate')}</h3>
          <FieldsForm
            locale={locale}
            action={generateFixtures.bind(null, locale, org.id, division.id)}
            label={t('fixtures.generate')}
            submitLabel={t('fixtures.generate')}
            hint={t('fixtures.timezoneHint', { timezone: org.timezone })}
            fields={[
              { kind: 'checkbox', name: 'doubleRound', label: t('fixtures.doubleRound') },
              { kind: 'date', name: 'firstRoundDate', label: t('fixtures.firstRoundDate') },
              {
                kind: 'number',
                name: 'daysBetweenRounds',
                label: t('fixtures.daysBetweenRounds'),
                min: 1,
                max: 28,
                defaultValue: '7',
              },
              { kind: 'time', name: 'kickoffTime', label: t('fixtures.kickoffTime') },
              {
                kind: 'checkbox',
                name: 'useHomeVenues',
                label: t('fixtures.useHomeVenues'),
                defaultChecked: true,
              },
            ]}
          />
        </div>
      )}
    </section>
  );
}
