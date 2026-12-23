'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { TEAM_GENDERS } from '@ss/sdk';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { FilledInputs, useFilled } from './filled';
import { FormSelect } from './FormSelect';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  label: string;
  submitLabel: string;
  venues: { id: string; name: string }[];
  /**
   * Create: the sports to choose from. Edit: the one sport the team plays,
   * shown read-only (it can't change after creation).
   */
  sports: { key: string; name: string }[];
  mode: 'create' | 'edit';
  initial?: {
    name: string;
    shortName: string | null;
    sport: string;
    gender: string;
    ageGroup: string | null;
    homeVenueId: string | null;
  };
}

export function TeamForm({
  locale,
  action,
  label,
  submitLabel,
  venues,
  sports,
  mode,
  initial,
}: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const filled = useFilled(state, {
    name: initial?.name ?? '',
    shortName: initial?.shortName ?? '',
    gender: initial?.gender ?? 'MEN',
    ageGroup: initial?.ageGroup ?? '',
    homeVenueId: initial?.homeVenueId ?? '',
  });
  const value = (name: keyof typeof filled): string => state.values?.[name] ?? filled[name];
  const sport = sports.find((s) => s.key === initial?.sport);

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {mode === 'edit' && <FilledInputs values={filled} typed={state.values} />}
      <label className="field">
        {t('teams.name')}
        <input
          className="input"
          name="name"
          required
          maxLength={120}
          defaultValue={value('name')}
        />
      </label>
      <label className="field">
        {t('teams.shortName')}
        <input
          className="input"
          name="shortName"
          maxLength={5}
          aria-describedby="short-name-hint"
          defaultValue={value('shortName')}
        />
        <span id="short-name-hint" className="text-xs font-normal text-slate-500">
          {t('teams.shortNameHint')}
        </span>
      </label>
      {mode === 'create' ? (
        <label className="field">
          {t('teams.sport')}
          <FormSelect
            name="sport"
            required
            defaultValue={state.values?.sport ?? sports[0]?.key ?? ''}
          >
            {sports.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </FormSelect>
        </label>
      ) : (
        <label className="field">
          {t('teams.sport')}
          <input
            className="input bg-slate-100"
            disabled
            aria-describedby="sport-hint"
            value={sport?.name ?? initial?.sport ?? ''}
            readOnly
          />
          <span id="sport-hint" className="text-xs font-normal text-slate-500">
            {t('teams.sportLocked')}
          </span>
        </label>
      )}
      <label className="field">
        {t('teams.gender')}
        <FormSelect name="gender" required defaultValue={value('gender')}>
          {TEAM_GENDERS.map((g) => (
            <option key={g} value={g}>
              {t(`teams.gender.${g}`)}
            </option>
          ))}
        </FormSelect>
      </label>
      <label className="field">
        {t('teams.ageGroup')}
        <input
          className="input"
          name="ageGroup"
          maxLength={40}
          aria-describedby="age-group-hint"
          defaultValue={value('ageGroup')}
        />
        <span id="age-group-hint" className="text-xs font-normal text-slate-500">
          {t('teams.ageGroupHint')}
        </span>
      </label>
      <label className="field">
        {t('teams.homeVenue')}
        <FormSelect name="homeVenueId" defaultValue={value('homeVenueId')}>
          <option value="">{t('teams.homeVenueNone')}</option>
          {venues.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </FormSelect>
      </label>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
