import { ActionButton } from '@/components/ActionButton';
import { LogoForm } from '@/components/LogoForm';
import { TeamForm } from '@/components/TeamForm';
import { serverApi } from '@/lib/api';
import { orMissing } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { archiveTeam, removeTeamCrest, setTeamCrest, updateTeam } from '../actions';

export default async function TeamPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string; teamId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, teamId } = await params;
  const org = await loadOrg(locale, orgId);
  const manage = canManage(org.roles);

  const api = await serverApi();
  const [team, venues, sports] = await orMissing(locale, () =>
    Promise.all([api.teams.get(org.id, teamId), api.venues.list(org.id), api.sports.list()]),
  );
  const sport = sports.find((s) => s.key === team.sport);
  const sportName = sport ? t(sport.nameKey) : team.sport;
  const venueName = venues.find((v) => v.id === team.homeVenueId)?.name;
  const crestAlt = t('teams.crest.alt', { name: team.name });

  return (
    <section className="flex max-w-md flex-col gap-6">
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{team.name}</h2>
        {team.archivedAt && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {t('common.archived')}
          </span>
        )}
      </div>
      {manage ? (
        <>
          <TeamForm
            locale={locale}
            mode="edit"
            action={updateTeam.bind(null, locale, org.id, team.id)}
            label={t('teams.edit')}
            submitLabel={t('common.save')}
            venues={venues}
            sports={[{ key: team.sport, name: sportName }]}
            initial={team}
          />
          <div className="flex flex-col gap-3 border-t border-slate-200 pt-4">
            <h3 className="font-medium">{t('teams.crest')}</h3>
            <LogoForm
              locale={locale}
              upload={setTeamCrest.bind(null, locale, org.id, team.id)}
              remove={removeTeamCrest.bind(null, locale, org.id, team.id)}
              url={team.logoUrl}
              alt={crestAlt}
              label={t('teams.crest')}
              fileLabel={t('teams.crest.file')}
              uploadLabel={t('teams.crest.upload')}
              removeLabel={t('teams.crest.remove')}
            />
          </div>
          {!team.archivedAt && (
            <div className="flex flex-col gap-2 border-t border-slate-200 pt-4">
              <p className="text-sm text-slate-600">{t('teams.archiveHint')}</p>
              <div>
                <ActionButton
                  locale={locale}
                  action={archiveTeam.bind(null, locale, org.id, team.id)}
                  label={t('teams.archive')}
                />
              </div>
            </div>
          )}
        </>
      ) : (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          {team.logoUrl && (
            <>
              <dt className="text-slate-500">{t('teams.crest')}</dt>
              <dd>
                <img src={team.logoUrl} alt={crestAlt} className="h-16 w-16 object-contain" />
              </dd>
            </>
          )}
          {team.shortName && (
            <>
              <dt className="text-slate-500">{t('teams.shortName')}</dt>
              <dd>{team.shortName}</dd>
            </>
          )}
          <dt className="text-slate-500">{t('teams.sport')}</dt>
          <dd>{sportName}</dd>
          <dt className="text-slate-500">{t('teams.gender')}</dt>
          <dd>{t(`teams.gender.${team.gender}`)}</dd>
          {team.ageGroup && (
            <>
              <dt className="text-slate-500">{t('teams.ageGroup')}</dt>
              <dd>{team.ageGroup}</dd>
            </>
          )}
          {venueName && (
            <>
              <dt className="text-slate-500">{t('teams.homeVenue')}</dt>
              <dd>{venueName}</dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}
