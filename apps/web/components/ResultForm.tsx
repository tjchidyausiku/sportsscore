'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { MatchQuestion, QuestionButtons } from './MatchQuestion';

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
  /** The stored result, which the fields are filled with: see `seenResult`. */
  seen: string;
  /** This page, without what was typed. */
  cancelHref: string;
  saved: boolean;
}

/**
 * One whole-number input per field and side. A failed save shows the error and keeps what was
 * typed. So does one that would undo what a phone or another person did: it says what.
 */
export function ResultForm({
  locale,
  action,
  label,
  submitLabel,
  sides,
  seen,
  cancelHref,
  saved,
}: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const { question } = state;

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {question && <MatchQuestion change="save" question={question} sides={sides} t={t} />}
      {/* What the person has seen: after a failed save still the result it was typed over. */}
      <input type="hidden" name="seen" value={question?.seen ?? state.values?.seen ?? seen} />
      {saved && !state.error && !question && (
        <p role="status" className="text-sm text-emerald-800">
          {t('common.saved')}
        </p>
      )}
      {/* Another stored result fills the fields again. Not a key of the form: without
          JavaScript, React finds what the action answered by the keys around it. */}
      <div key={seen} className="grid gap-4 sm:grid-cols-2">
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
      {question ? (
        <QuestionButtons change="save" cancelHref={cancelHref} pending={pending} t={t} />
      ) : (
        <div>
          <button type="submit" className="btn" disabled={pending}>
            {submitLabel}
          </button>
        </div>
      )}
    </form>
  );
}
