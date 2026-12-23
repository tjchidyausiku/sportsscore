import { notFound } from 'next/navigation';
import { Breadcrumb } from '@/components/Breadcrumb';
import { SquadEditor } from '@/components/SquadEditor';
import { serverApi } from '@/lib/api';
import { loadSeason } from '@/lib/competitions';
import { orLogin, orMissing } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { teamDetail } from '@/lib/team-names';
import { canEditSquads, loadOrg } from '@/lib/workspace';
import { saveSquad } from '../../../actions';

type Query = { q?: string | string[]; saved?: string | string[] };

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function SquadPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; seasonId: string; teamId: string }>;
  searchParams: Promise<Query>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, seasonId, teamId } = await params;
  const org = await loadOrg(locale, orgId);
  const canEdit = canEditSquads(org.roles);
  const query = await searchParams;
  const q = first(query.q)?.trim() || undefined;
  const saved = first(query.saved) === '1';
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { season, competition } = await loadSeason(api, locale, org.id, seasonId);
  const team = await orMissing(locale, () => api.teams.get(org.id, teamId));
  // A team of another sport can't have a squad in this competition.
  if (team.sport !== competition.sport) notFound();
  const [squad, sports] = await orLogin(locale, () =>
    Promise.all([api.competitions.squad(org.id, season.id, team.id), api.sports.list()]),
  );
  const positions = (sports.find((s) => s.key === competition.sport)?.positions ?? []).map((p) => ({
    key: p.key,
    label: t(p.labelKey),
  }));
  const positionLabel = new Map(positions.map((p) => [p.key, p.label]));
  const found =
    canEdit && q ? await orLogin(locale, () => api.players.list(org.id, { q })) : undefined;
  const inSquad = new Set(squad.members.map((m) => m.playerId));
  const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name, href: `${base}/seasons/${season.id}` },
          { label: team.name },
        ]}
      />
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t('squads.title', { team: team.name })}</h2>
        <span className="text-sm text-slate-500">{teamDetail(team, t)}</span>
      </div>

      {canEdit ? (
        <>
          <SquadEditor
            // A saved change starts the form afresh: its state holds the draft of the last search.
            key={JSON.stringify(squad.members.map((m) => [m.playerId, m.shirtNumber, m.position]))}
            locale={locale}
            action={saveSquad.bind(null, locale, org.id, season.id, team.id)}
            label={t('squads.form')}
            members={squad.members.map((m) => ({
              playerId: m.playerId,
              name: fullName(m.player),
              shirtNumber: m.shirtNumber,
              position: m.position,
            }))}
            positions={positions}
            results={found?.items
              .filter((p) => !inSquad.has(p.id))
              .map((p) => ({ id: p.id, name: fullName(p) }))}
            moreResults={found?.nextCursor != null}
            q={q}
            saved={saved}
          />
        </>
      ) : squad.members.length === 0 ? (
        <p className="text-slate-600">{t('squads.empty')}</p>
      ) : (
        <ul
          aria-label={t('squads.members')}
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {squad.members.map((m) => (
            <li key={m.playerId} className="flex items-center justify-between gap-4 px-4 py-3">
              <span className="font-medium">{fullName(m.player)}</span>
              <span className="text-sm text-slate-500">
                {[
                  m.shirtNumber === null ? null : `#${m.shirtNumber}`,
                  m.position ? (positionLabel.get(m.position) ?? m.position) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
