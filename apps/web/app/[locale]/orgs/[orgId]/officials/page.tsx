import type { OfficialView } from '@ss/sdk';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionButton } from '@/components/ActionButton';
import { FieldsForm, type Field } from '@/components/FieldsForm';
import { serverApi } from '@/lib/api';
import { mailtoHref, telHref } from '@/lib/contact';
import { orLogin } from '@/lib/guard';
import { localeParams } from '@/lib/i18n';
import { canManage, loadOrg } from '@/lib/workspace';
import { createOfficial, setArchived, updateOfficial } from './actions';

const LIST = 'divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white';
const LINK = 'text-sm text-emerald-800 underline';

/** The officials of the organisation with their contact details, for admins only. */
export default async function OfficialsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; orgId: string }>;
  searchParams: Promise<{ edit?: string | string[] }>;
}) {
  const { locale, t } = await localeParams(params);
  const org = await loadOrg(locale, (await params).orgId);
  if (!canManage(org.roles)) redirect(`/${locale}/orgs/${org.id}`);
  const editing = (await searchParams).edit;
  const base = `/${locale}/orgs/${org.id}/officials`;
  const api = await serverApi();
  const all = await orLogin(locale, () => api.officials.list(org.id, { includeArchived: true }));
  const active = all.filter((one) => one.archivedAt === null);
  const archived = all.filter((one) => one.archivedAt !== null);

  const fields = (official?: OfficialView): Field[] => [
    {
      ...{ kind: 'text', name: 'fullName', label: t('officials.fullName'), maxLength: 120 },
      defaultValue: official?.fullName,
    },
    {
      ...{ kind: 'text', name: 'phone', label: t('officials.phone'), maxLength: 40 },
      ...{ required: false, defaultValue: official?.phone ?? undefined },
    },
    {
      ...{ kind: 'text', name: 'email', label: t('officials.email'), maxLength: 254 },
      ...{ required: false, defaultValue: official?.email ?? undefined },
    },
  ];
  const contact = ({ fullName, phone, email }: OfficialView) => {
    const tel = phone && telHref(phone);
    return (
      <div className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
        <span className="font-medium">{fullName}</span>
        {phone &&
          (tel ? (
            <a className={LINK} href={tel}>
              {phone}
            </a>
          ) : (
            <span className="text-sm text-slate-500">{phone}</span>
          ))}
        {email && (
          <a className={LINK} href={mailtoHref(email)}>
            {email}
          </a>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <h2 id="officials-heading" className="text-lg font-semibold">
          {t('officials.title')}
        </h2>
        <p className="text-slate-600">{t('officials.intro')}</p>
        {active.length === 0 ? (
          <p className="text-slate-600">
            {t(archived.length === 0 ? 'officials.empty' : 'officials.allArchived')}
          </p>
        ) : (
          <ul aria-labelledby="officials-heading" className={LIST}>
            {active.map((official) => (
              <li key={official.id} className="flex flex-col gap-3 px-4 py-3">
                <div className="flex items-start justify-between gap-4">
                  {contact(official)}
                  {editing !== official.id && (
                    <div className="flex items-start gap-2">
                      <Link
                        className="btn-secondary"
                        href={`${base}?edit=${official.id}`}
                        aria-label={t('officials.editName', { name: official.fullName })}
                      >
                        {t('common.edit')}
                      </Link>
                      <ActionButton
                        locale={locale}
                        action={setArchived.bind(null, locale, org.id, official.id, true)}
                        label={t('officials.archive')}
                        name={t('officials.archiveName', { name: official.fullName })}
                      />
                    </div>
                  )}
                </div>
                {editing === official.id && (
                  <div className="flex max-w-md flex-col gap-3">
                    <FieldsForm
                      locale={locale}
                      action={updateOfficial.bind(null, locale, org.id, official.id)}
                      label={t('officials.edit')}
                      submitLabel={t('common.save')}
                      fields={fields(official)}
                      postFilled
                    />
                    <Link className={LINK} href={base}>
                      {t('common.cancel')}
                    </Link>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex max-w-md flex-col gap-4">
        <h2 className="text-lg font-semibold">{t('officials.new')}</h2>
        {/* A new form after each one that was added, so that nothing of it is left. */}
        <FieldsForm
          key={all.length}
          locale={locale}
          action={createOfficial.bind(null, locale, org.id)}
          label={t('officials.new')}
          submitLabel={t('officials.create')}
          fields={fields()}
        />
      </section>
      {archived.length > 0 && (
        <section className="flex flex-col gap-4">
          <h2 id="archived-heading" className="text-lg font-semibold">
            {t('officials.archived')}
          </h2>
          <p className="text-slate-600">{t('officials.archivedHint')}</p>
          <ul aria-labelledby="archived-heading" className={LIST}>
            {archived.map((official) => (
              <li key={official.id} className="flex items-start justify-between gap-4 px-4 py-3">
                {contact(official)}
                <ActionButton
                  locale={locale}
                  action={setArchived.bind(null, locale, org.id, official.id, false)}
                  label={t('officials.bringBack')}
                  name={t('officials.bringBackName', { name: official.fullName })}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
