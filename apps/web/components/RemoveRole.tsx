'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState, useEffect, useRef } from 'react';
import type { FormState } from '@/lib/forms';

interface Props {
  locale: Locale;
  /** The Server Action, bound to the member and the role. It may ask before it does anything. */
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** The role, already translated. */
  role: string;
  name: string;
  /** Where "Cancel" goes. */
  cancelHref: string;
}

/** Takes a role from a member. The question comes from the server, so it needs no JavaScript. */
export function RemoveRole({ locale, action, role, name, cancelHref }: Props) {
  const t = createTranslator(locale);
  const [{ error, asks }, formAction, pending] = useActionState(action, {});
  // The button that was pressed is gone, and the focus with it.
  const question = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asks) question.current?.focus();
  }, [asks]);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="alert">
          {t(error)}
        </p>
      )}
      {asks ? (
        <>
          <div ref={question} tabIndex={-1} role="alert" className="alert flex flex-col gap-1">
            <p className="font-semibold">{t('people.removeAsk', { role, name })}</p>
            <p>{t('people.codesLeft')}</p>
          </div>
          <input type="hidden" name="confirm" value="yes" />
          <div className="flex flex-wrap gap-3">
            <button type="submit" className="btn" disabled={pending}>
              {t('people.removeYes')}
            </button>
            <a className="btn-secondary" href={cancelHref}>
              {t('common.cancel')}
            </a>
          </div>
        </>
      ) : (
        <button
          type="submit"
          className="btn-secondary"
          disabled={pending}
          aria-label={t('people.removeRoleFor', { role, name })}
        >
          {t('people.removeRole')}
        </button>
      )}
    </form>
  );
}
