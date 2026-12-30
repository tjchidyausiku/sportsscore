'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { scorerText } from '@/lib/scorer-text';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  label: string;
  submitLabel: string;
  /** Each side, home first: its heading and its fields (labels already translated). */
  sides: {
    side: 'home' | 'away';
    legend: string;
    fields: { name: string; label: string; value: string }[];
  }[];
  saved: boolean;
}

/**
 * One whole-number input per field and side. A failed save shows the error and keeps what was
 * typed. So does one while a phone scores the match: it says who does, and what saving means.
 */
export function ResultForm({ locale, action, label, submitLabel, sides, saved }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {state.scorer && (
        <div role="alert" className="alert flex flex-col gap-1">
          <p className="font-semibold">{scorerText(state.scorer.name, t)}</p>
          <p>{t('fixtures.scoringWarning')}</p>
          <input type="hidden" name="confirmScorer" value={state.scorer.confirm} />
        </div>
      )}
      {saved && !state.error && !state.scorer && (
        <p role="status" className="text-sm text-emerald-800">
          {t('common.saved')}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {sides.map(({ side, legend, fields }) => (
          <fieldset
            key={side}
            className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4"
          >
            <legend className="px-1 text-sm font-semibold">{legend}</legend>
            {fields.map((field) => {
              const name = `${side}:${field.name}`;
              return (
                <label key={name} className="field">
                  {field.label}
                  <input
                    className="input"
                    type="number"
                    inputMode="numeric"
                    name={name}
                    min={0}
                    step={1}
                    required
                    defaultValue={state.values?.[name] ?? field.value}
                  />
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {state.scorer ? t('fixtures.scoringConfirm') : submitLabel}
        </button>
      </div>
    </form>
  );
}
