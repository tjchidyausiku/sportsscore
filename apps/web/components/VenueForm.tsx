'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** The accessible name of the form, and nothing else. */
  label: string;
  submitLabel: string;
  initial?: {
    name: string;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
    capacity: number | null;
  };
}

export function VenueForm({ locale, action, label, submitLabel, initial }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const value = (name: string, fallback: string | number | null | undefined): string =>
    state.values?.[name] ?? (fallback === null || fallback === undefined ? '' : String(fallback));

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      <label className="field">
        {t('venues.name')}
        <input
          className="input"
          name="name"
          required
          maxLength={120}
          defaultValue={value('name', initial?.name)}
        />
      </label>
      <label className="field">
        {t('venues.address')}
        <input
          className="input"
          name="address"
          maxLength={255}
          defaultValue={value('address', initial?.address)}
        />
      </label>
      <div className="grid grid-cols-3 gap-4">
        <label className="field">
          {t('venues.latitude')}
          <input
            className="input"
            name="latitude"
            inputMode="decimal"
            defaultValue={value('latitude', initial?.latitude)}
          />
        </label>
        <label className="field">
          {t('venues.longitude')}
          <input
            className="input"
            name="longitude"
            inputMode="decimal"
            defaultValue={value('longitude', initial?.longitude)}
          />
        </label>
        <label className="field">
          {t('venues.capacity')}
          <input
            className="input"
            name="capacity"
            inputMode="numeric"
            defaultValue={value('capacity', initial?.capacity)}
          />
        </label>
      </div>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
