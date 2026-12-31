'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';

interface Props {
  locale: Locale;
  /** A Server Action with its ids already bound (archive, delete). */
  action: () => Promise<FormState>;
  label: string;
  /** Its accessible name, where several buttons have the same label. */
  name?: string;
}

/** A button that runs one Server Action and shows its translated error next to it. */
export function ActionButton({ locale, action, label, name }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      <button type="submit" className="btn-secondary" disabled={pending} aria-label={name}>
        {label}
      </button>
    </form>
  );
}
