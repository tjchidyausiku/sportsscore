'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import type { Role } from '@ss/sdk';
import { useActionState } from 'react';
import type { InviteState } from '@/lib/forms';
import { FormSelect } from './FormSelect';
import { TeamTicks, type TeamChoice } from './TeamTicks';

interface Props {
  locale: Locale;
  action: (state: InviteState, form: FormData) => Promise<InviteState>;
  /** The roles the user may give. */
  roles: Role[];
  defaultRole: Role;
  /** The teams that can be linked: the active ones. */
  teams: TeamChoice[];
}

/** Invites someone by email. A refused invitation keeps what was typed and ticked. */
export function InviteForm({ locale, action, roles, defaultRole, teams }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form
      action={formAction}
      aria-label={t('people.invite')}
      className="flex flex-col gap-4"
      noValidate
    >
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      <label className="field">
        {t('people.email')}
        <input
          className="input"
          type="email"
          name="email"
          required
          maxLength={254}
          defaultValue={state.values?.email ?? ''}
        />
      </label>
      <label className="field">
        {t('people.role')}
        <FormSelect name="role" defaultValue={state.values?.role ?? defaultRole}>
          {roles.map((role) => (
            <option key={role} value={role}>
              {t(`roles.${role}`)}
            </option>
          ))}
        </FormSelect>
      </label>
      {teams.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium text-slate-700">
            {t('people.inviteTeams')}
          </legend>
          <TeamTicks locale={locale} teams={teams} ticked={state.teamIds} />
        </fieldset>
      )}
      <p className="text-xs text-slate-500">{t('people.inviteHint')}</p>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('people.send')}
        </button>
      </div>
    </form>
  );
}
