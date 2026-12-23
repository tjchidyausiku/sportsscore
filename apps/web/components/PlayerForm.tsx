'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { PLAYER_GENDERS } from '@ss/sdk';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { FilledInputs, useFilled } from './filled';
import { FormSelect } from './FormSelect';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  label: string;
  submitLabel: string;
  initial?: {
    firstName: string;
    lastName: string;
    displayName: string | null;
    dateOfBirth: string | null;
    gender: string;
    hiddenFromPublic: boolean;
  };
}

export function PlayerForm({ locale, action, label, submitLabel, initial }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const filled = useFilled(state, {
    firstName: initial?.firstName ?? '',
    lastName: initial?.lastName ?? '',
    displayName: initial?.displayName ?? '',
    dateOfBirth: initial?.dateOfBirth ?? '',
    gender: initial?.gender ?? 'UNDISCLOSED',
  });
  const value = (name: keyof typeof filled): string => state.values?.[name] ?? filled[name];
  // As in SiteForm: the box is saved only when it differs from what it showed.
  const hiddenWas = state.values
    ? state.values.hiddenFromPublicWas
    : initial?.hiddenFromPublic
      ? 'on'
      : '';

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {initial && <FilledInputs values={filled} typed={state.values} />}
      <div className="grid grid-cols-2 gap-4">
        <label className="field">
          {t('players.firstName')}
          <input
            className="input"
            name="firstName"
            required
            maxLength={100}
            defaultValue={value('firstName')}
          />
        </label>
        <label className="field">
          {t('players.lastName')}
          <input
            className="input"
            name="lastName"
            required
            maxLength={100}
            defaultValue={value('lastName')}
          />
        </label>
      </div>
      <label className="field">
        {t('players.displayName')}
        <input
          className="input"
          name="displayName"
          maxLength={100}
          aria-describedby="display-name-hint"
          defaultValue={value('displayName')}
        />
        <span id="display-name-hint" className="text-xs font-normal text-slate-500">
          {t('players.displayNameHint')}
        </span>
      </label>
      <label className="field">
        {t('players.gender')}
        <FormSelect name="gender" required defaultValue={value('gender')}>
          {PLAYER_GENDERS.map((g) => (
            <option key={g} value={g}>
              {t(`players.gender.${g}`)}
            </option>
          ))}
        </FormSelect>
      </label>
      <label className="field">
        {t('players.dateOfBirth')}
        <input
          className="input"
          type="date"
          name="dateOfBirth"
          aria-describedby="dob-hint"
          defaultValue={value('dateOfBirth')}
        />
        <span id="dob-hint" className="text-xs font-normal text-slate-500">
          {t('players.dateOfBirthHint')}
        </span>
      </label>
      {/* Only an existing player can be hidden: a new one is hidden by editing. */}
      {initial && (
        <div key={hiddenWas} className="flex flex-col gap-1">
          <input type="hidden" name="hiddenFromPublicWas" value={hiddenWas} />
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              name="hiddenFromPublic"
              aria-describedby="hidden-hint"
              defaultChecked={
                state.values ? 'hiddenFromPublic' in state.values : initial.hiddenFromPublic
              }
            />
            {t('players.hiddenFromPublic')}
          </label>
          <p id="hidden-hint" className="text-xs text-slate-500">
            {t('players.hiddenFromPublicHint')}
          </p>
        </div>
      )}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
