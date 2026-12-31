import { officialRole, type Locale, type Translator } from '@ss/i18n';
import { OFFICIAL_ROLES, type AppointmentView, type OfficialView } from '@ss/sdk';
import Link from 'next/link';
import type { FormState } from '@/lib/forms';
import { FieldsForm } from './FieldsForm';

/**
 * Who officiates the match: names by role for whoever sees it, and the form for an admin.
 * Contact details stay on the page of the officials.
 */
export function MatchOfficials(props: {
  locale: Locale;
  appointed: readonly AppointmentView[];
  /** Those who can be appointed; empty for who may not appoint. */
  register: readonly OfficialView[];
  registerHref: string;
  /** Only for who may appoint. */
  save: ((state: FormState, form: FormData) => Promise<FormState>) | null;
  t: Translator;
}) {
  const { locale, appointed, register, registerHref, save, t } = props;
  // An archived official stays where they are, and can be chosen nowhere else.
  const optionsFor = (current: AppointmentView | undefined) => {
    const isGone = current && !register.some(({ id }) => id === current.officialId);
    return [
      { value: '', label: t('officials.nobody') },
      ...(isGone
        ? [
            {
              value: current.officialId,
              label: t('officials.archivedName', { name: current.name }),
            },
          ]
        : []),
      ...register.map(({ id, fullName }) => ({ value: id, label: fullName })),
    ];
  };
  const canChoose = save !== null && (register.length > 0 || appointed.length > 0);
  return (
    <section
      aria-labelledby="match-officials"
      className="flex max-w-md flex-col gap-3 [overflow-wrap:anywhere]"
    >
      <h3 id="match-officials" className="font-medium">
        {t('officials.title')}
      </h3>
      {!canChoose && appointed.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {appointed.map(({ role, name }) => (
            <li key={role}>{t('officials.line', { role: officialRole(t, role), name })}</li>
          ))}
        </ul>
      )}
      {!canChoose && appointed.length === 0 && (
        <p className="text-slate-600">{t('officials.noneAppointed')}</p>
      )}
      {canChoose && (
        <FieldsForm
          locale={locale}
          action={save}
          label={t('officials.title')}
          submitLabel={t('officials.saveAppointed')}
          postFilled
          fields={OFFICIAL_ROLES.map((role) => {
            const current = appointed.find((one) => one.role === role);
            return {
              kind: 'select',
              name: role,
              label: officialRole(t, role),
              options: optionsFor(current),
              defaultValue: current?.officialId ?? '',
            };
          })}
        />
      )}
      {save && (
        <Link className="text-sm text-emerald-800 underline" href={registerHref}>
          {t('officials.manage')}
        </Link>
      )}
    </section>
  );
}
