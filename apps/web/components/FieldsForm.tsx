'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { FormSelect } from './FormSelect';

/** Labels are already translated by the page: this component only lays the fields out. */
export type Field =
  | {
      kind: 'text' | 'date' | 'time' | 'number';
      name: string;
      label: string;
      required?: boolean;
      maxLength?: number;
      min?: number;
      max?: number;
      defaultValue?: string;
    }
  | {
      kind: 'select';
      name: string;
      label: string;
      options: { value: string; label: string }[];
      defaultValue?: string;
    }
  | { kind: 'checkbox'; name: string; label: string; defaultChecked?: boolean };

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** The accessible name of the form. */
  label: string;
  submitLabel: string;
  fields: Field[];
  /** Shown under the fields, e.g. which time zone times are entered in. */
  hint?: string;
  /**
   * For a form that edits: also post what each input was filled with, as `<name>Was`,
   * so the action can tell what was changed. After a refused save it stays what it was.
   */
  postFilled?: boolean;
  /** The page's word that the last save worked; an error since then hides it. */
  saved?: boolean;
}

/** A form made of simple fields. A failed save shows the error and keeps what was typed. */
export function FieldsForm(props: Props) {
  const { locale, action, label, submitLabel, fields, hint, postFilled, saved } = props;
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const typed = state.values;

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-4" noValidate>
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {saved && !state.error && (
        <p role="status" className="text-sm text-emerald-800">
          {t('common.saved')}
        </p>
      )}
      {postFilled &&
        fields.map(
          (field) =>
            field.kind !== 'checkbox' && (
              <input
                key={field.name}
                type="hidden"
                name={`${field.name}Was`}
                defaultValue={typed ? typed[`${field.name}Was`] : (field.defaultValue ?? '')}
              />
            ),
        )}
      {fields.map((field) => {
        if (field.kind === 'checkbox') {
          return (
            <label key={field.name} className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                name={field.name}
                defaultChecked={typed ? field.name in typed : field.defaultChecked}
              />
              {field.label}
            </label>
          );
        }
        const value = typed?.[field.name] ?? field.defaultValue ?? '';
        if (field.kind === 'select') {
          return (
            <label key={field.name} className="field">
              {field.label}
              <FormSelect name={field.name} required defaultValue={value}>
                {field.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </FormSelect>
            </label>
          );
        }
        return (
          <label key={field.name} className="field">
            {field.label}
            <input
              className="input"
              type={field.kind}
              name={field.name}
              required={field.required ?? true}
              maxLength={field.maxLength}
              min={field.min}
              max={field.max}
              defaultValue={value}
            />
          </label>
        );
      })}
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
