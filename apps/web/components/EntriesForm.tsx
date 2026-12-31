'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { EntriesState } from '@/lib/forms';
import { TeamTicks, type TeamChoice } from './TeamTicks';

interface Props {
  locale: Locale;
  action: (state: EntriesState, form: FormData) => Promise<EntriesState>;
  label: string;
  /** Shown when there is no team to tick. */
  empty: string;
  /**
   * Every team that can be ticked: the active ones plus any ticked one that is
   * archived. The form posts the ticked ones as the whole new list.
   */
  teams: TeamChoice[];
  saved: boolean;
  /** What to know before saving. */
  hint?: string;
}

/** Sets a list of teams: those of a division, or those a member is linked to. */
export function EntriesForm({ locale, action, label, empty, teams, saved, hint }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} aria-label={label} className="flex flex-col gap-3" noValidate>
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
      {teams.length === 0 ? (
        <p className="text-slate-600">{empty}</p>
      ) : (
        // After a failed save: the ticks as posted, not the stored entries.
        <TeamTicks locale={locale} teams={teams} ticked={state.teamIds} />
      )}
      {hint && <p className="max-w-2xl text-sm text-slate-600">{hint}</p>}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('divisions.saveTeams')}
        </button>
      </div>
    </form>
  );
}
