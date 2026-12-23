'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { EntriesState } from '@/lib/forms';

interface Props {
  locale: Locale;
  action: (state: EntriesState, form: FormData) => Promise<EntriesState>;
  label: string;
  /**
   * Every team that can be ticked: the sport's active teams plus any entered team
   * that is archived. The form posts the ticked ones as the division's whole list.
   */
  teams: { id: string; name: string; detail: string; entered: boolean; archived: boolean }[];
  saved: boolean;
}

export function EntriesForm({ locale, action, label, teams, saved }: Props) {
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
        <p className="text-slate-600">{t('divisions.noTeams')}</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {teams.map((team) => (
            <li key={team.id}>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="teamId"
                  value={team.id}
                  // After a failed save: the ticks as posted, not the stored entries.
                  defaultChecked={state.teamIds?.includes(team.id) ?? team.entered}
                />
                {team.name} <span className="text-slate-500">{team.detail}</span>
                {team.archived && (
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {t('common.archived')}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      )}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('divisions.saveTeams')}
        </button>
      </div>
    </form>
  );
}
