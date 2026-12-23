'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { AcceptInviteState } from '@/app/[locale]/invite/[token]/actions';

interface Props {
  locale: Locale;
  action: (state: AcceptInviteState, form: FormData) => Promise<AcceptInviteState>;
}

export function InviteAcceptForm({ locale, action }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      <button type="submit" className="btn" disabled={pending}>
        {t('invitations.accept')}
      </button>
    </form>
  );
}
