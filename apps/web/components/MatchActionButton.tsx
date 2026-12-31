'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { MatchQuestion, QuestionButtons, type ResultSide } from './MatchQuestion';

interface Props {
  locale: Locale;
  /** A Server Action with its ids already bound. */
  action: (state: FormState, form: FormData) => Promise<FormState>;
  change: 'clear' | 'abandon';
  label: string;
  /** The result as the page shows it: see `seenResult`. */
  seen: string;
  sides: readonly ResultSide[];
  cancelHref: string;
}

/** A button that changes a match, and first asks when that would undo what a phone has done. */
export function MatchActionButton({
  locale,
  action,
  change,
  label,
  seen,
  sides,
  cancelHref,
}: Props) {
  const t = createTranslator(locale);
  const [{ error, question }, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="alert">
          {t(error)}
        </p>
      )}
      <input type="hidden" name="seen" value={question?.seen ?? seen} />
      {question ? (
        <>
          <MatchQuestion change={change} question={question} sides={sides} t={t} />
          <QuestionButtons change={change} cancelHref={cancelHref} pending={pending} t={t} />
        </>
      ) : (
        <div>
          <button type="submit" className="btn-secondary" disabled={pending}>
            {label}
          </button>
        </div>
      )}
    </form>
  );
}
