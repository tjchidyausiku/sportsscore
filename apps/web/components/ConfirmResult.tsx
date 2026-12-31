'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';

interface Props {
  locale: Locale;
  /** The Server Action, bound to the match. */
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** Of the match as this page shows it: nothing else is confirmed. */
  recordHash: string;
  /** The match is on one phone, so only the referee's signature is missing. */
  onePhone: boolean;
  /** "Dynamos 2 – 1 CAPS", of the same moment. */
  result: string;
}

/** An admin confirms the result in place of the teams, and says why. */
export function ConfirmResult({ locale, action, recordHash, onePhone, result }: Props) {
  const t = createTranslator(locale);
  const [{ error, values }, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} aria-label={t('fixtures.confirm')} className="flex flex-col gap-3">
      <h4 className="text-sm font-medium">{t('fixtures.confirm')}</h4>
      {error && (
        <p role="alert" className="alert">
          {t(error)}
        </p>
      )}
      <p className="text-sm">
        {t(onePhone ? 'fixtures.confirmTextReferee' : 'fixtures.confirmText', { result })}
      </p>
      <input type="hidden" name="recordHash" value={recordHash} />
      <label className="field">
        {t('fixtures.confirmReason')}
        <input
          className="input"
          name="reason"
          required
          maxLength={200}
          defaultValue={values?.reason}
        />
      </label>
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('fixtures.confirmYes')}
        </button>
      </div>
    </form>
  );
}
