'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  label: string;
  submitLabel: string;
  /** The equation of each editable column, with its translated label. */
  columns: { key: string; label: string; expr: string }[];
  saved: boolean;
}

/**
 * One equation input per column. A rejected equation is shown in its own row: the
 * text as typed and a caret under the offending character (the API's 0-based position).
 */
export function TableSettingsForm({ locale, action, label, submitLabel, columns, saved }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});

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
      <ul className="flex flex-col gap-3">
        {columns.map((column) => {
          const name = `expr:${column.key}`;
          const typed = state.values?.[name] ?? column.expr;
          const problem = state.problem?.column === column.key ? state.problem : null;
          return (
            <li key={column.key} className="flex flex-col gap-1">
              <label className="field">
                {column.label}
                <input
                  className="input font-mono"
                  type="text"
                  name={name}
                  required
                  maxLength={500}
                  defaultValue={typed}
                  aria-invalid={problem ? true : undefined}
                />
              </label>
              {problem && (
                <>
                  <p className="text-sm text-red-800">
                    {t('tableSettings.problemAt', { position: problem.position + 1 })}
                  </p>
                  <pre
                    data-testid="caret"
                    aria-hidden="true"
                    className="overflow-x-auto rounded-md bg-red-50 px-3 py-2 font-mono text-sm text-red-800"
                  >
                    {`${typed}\n${' '.repeat(problem.position)}^`}
                  </pre>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
