import { ActionButton } from '@/components/ActionButton';
import { Breadcrumb } from '@/components/Breadcrumb';
import { TableSettingsForm } from '@/components/TableSettingsForm';
import { serverApi } from '@/lib/api';
import { loadSeason } from '@/lib/competitions';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { effectiveConfig, isEditable } from '@/lib/table';
import { canManage, loadOrg } from '@/lib/workspace';
import { resetTableConfig, saveTableConfig } from '../../actions';

export default async function TableSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string; seasonId: string }>;
  searchParams: Promise<{ saved?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const { orgId, seasonId } = await params;
  const org = await loadOrg(locale, orgId);
  const manage = canManage(org.roles);
  const saved = (await searchParams).saved === '1';
  const base = `/${locale}/orgs/${org.id}`;

  const api = await serverApi();
  const { season, competition } = await loadSeason(api, locale, org.id, seasonId);
  const sports = await orLogin(locale, () => api.sports.list());
  const sport = sports.find((s) => s.key === competition.sport);
  const columns = (sport ? effectiveConfig(season, sport).columns : [])
    .filter(isEditable)
    .map((column) => ({ key: column.key, label: t(column.labelKey), expr: column.expr }));

  return (
    <section className="flex flex-col gap-6">
      <Breadcrumb
        label={t('common.breadcrumb')}
        items={[
          { label: t('competitions.title'), href: `${base}/competitions` },
          { label: competition.name, href: `${base}/competitions/${competition.id}` },
          { label: season.name, href: `${base}/seasons/${season.id}` },
          { label: t('tableSettings.title') },
        ]}
      />
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t('tableSettings.title')}</h2>
        <p className="text-sm text-slate-600">
          {t(manage ? 'tableSettings.hint' : 'tableSettings.readOnlyHint')}
        </p>
        {manage && <p className="text-sm text-slate-600">{t('tableSettings.pointsHint')}</p>}
        <p className="text-sm text-slate-500">
          {t(season.tableConfig ? 'tableSettings.custom' : 'tableSettings.default')}
        </p>
      </div>

      <div className="flex max-w-xl flex-col gap-4">
        {manage ? (
          <>
            <TableSettingsForm
              // A save or reset starts the inputs again from the stored equations.
              key={JSON.stringify(columns)}
              locale={locale}
              action={saveTableConfig.bind(null, locale, org.id, season.id)}
              label={t('tableSettings.title')}
              submitLabel={t('tableSettings.save')}
              columns={columns}
              saved={saved}
            />
            {season.tableConfig && (
              <div>
                <ActionButton
                  locale={locale}
                  action={resetTableConfig.bind(null, locale, org.id, season.id)}
                  label={t('tableSettings.reset')}
                />
              </div>
            )}
          </>
        ) : (
          <dl className="flex flex-col gap-2 text-sm">
            {columns.map((column) => (
              <div key={column.key} className="flex justify-between gap-4">
                <dt className="font-medium">{column.label}</dt>
                <dd>
                  <code>{column.expr}</code>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}
