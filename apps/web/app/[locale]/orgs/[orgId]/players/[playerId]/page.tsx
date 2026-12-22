import { ActionButton } from '@/components/ActionButton';
import { PlayerForm } from '@/components/PlayerForm';
import { serverApi } from '@/lib/api';
import { orMissing } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { archivePlayer, updatePlayer } from '../actions';

export default async function PlayerPage({
  params,
}: {
  params: Promise<{ locale: string; orgId: string; playerId: string }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, playerId } = await params;
  const org = await loadOrg(locale, orgId);
  const api = await serverApi();
  const player = await orMissing(locale, () => api.players.get(org.id, playerId));

  return (
    <section className="flex max-w-md flex-col gap-6">
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">
          {player.firstName} {player.lastName}
        </h2>
        {player.archivedAt && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {t('common.archived')}
          </span>
        )}
      </div>
      {canManage(org.roles) ? (
        <>
          <PlayerForm
            locale={locale}
            action={updatePlayer.bind(null, locale, org.id, player.id)}
            label={t('players.edit')}
            submitLabel={t('common.save')}
            initial={player}
          />
          {!player.archivedAt && (
            <div className="flex flex-col gap-2 border-t border-slate-200 pt-4">
              <p className="text-sm text-slate-600">{t('players.archiveHint')}</p>
              <div>
                <ActionButton
                  locale={locale}
                  action={archivePlayer.bind(null, locale, org.id, player.id)}
                  label={t('players.archive')}
                />
              </div>
            </div>
          )}
        </>
      ) : (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          {player.displayName && (
            <>
              <dt className="text-slate-500">{t('players.displayName')}</dt>
              <dd>{player.displayName}</dd>
            </>
          )}
          <dt className="text-slate-500">{t('players.gender')}</dt>
          <dd>{t(`players.gender.${player.gender}`)}</dd>
          {/* The API sends a date of birth only to roles allowed to see it; no row otherwise. */}
          {player.dateOfBirth && (
            <>
              <dt className="text-slate-500">{t('players.dateOfBirth')}</dt>
              <dd>{player.dateOfBirth}</dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}
