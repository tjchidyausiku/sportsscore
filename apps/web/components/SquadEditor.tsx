'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { SquadState } from '@/lib/squad';

interface Props {
  locale: Locale;
  action: (state: SquadState, form: FormData) => Promise<SquadState>;
  label: string;
  members: {
    playerId: string;
    name: string;
    shirtNumber: number | null;
    position: string | null;
  }[];
  positions: { key: string; label: string }[];
  /** The players a search found who are not in the squad yet; undefined when nothing was searched. */
  results?: { id: string; name: string }[];
  /** More players matched than the search shows. */
  moreResults?: boolean;
  /** The search box's text. */
  q?: string;
  saved: boolean;
}

/**
 * One form for the whole squad: the search box, rows to edit, tick-to-remove, Save, then
 * the search results with an Add button each. Search comes first, so it is what pressing
 * Enter submits. A search is a server action that saves nothing and returns the results with
 * the posted draft, so no edit is lost; Add saves the rows with one more player.
 */
export function SquadEditor({
  locale,
  action,
  label,
  members,
  positions,
  results,
  moreResults,
  q,
  saved,
}: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  // After a search or a failed save the form shows what was posted, not the saved rows.
  const typed = state.draft?.values;
  const removed = state.draft?.remove;
  const found = state.results ?? results;
  const more = state.results ? state.moreResults : moreResults;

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
      <div role="search" className="flex max-w-xl gap-2">
        <input
          className="input flex-1"
          type="search"
          name="q"
          defaultValue={state.draft?.q ?? q ?? ''}
          aria-label={t('players.searchLabel')}
          placeholder={t('players.searchLabel')}
          maxLength={100}
        />
        <button type="submit" name="intent" value="search" className="btn" disabled={pending}>
          {t('common.search')}
        </button>
      </div>

      {members.length === 0 ? (
        <p className="text-slate-600">{t('squads.empty')}</p>
      ) : (
        <ul
          aria-label={t('squads.members')}
          className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
        >
          {members.map((m) => {
            const position = typed?.[`position:${m.playerId}`] ?? m.position ?? '';
            return (
              <li key={m.playerId} className="flex flex-wrap items-end gap-4 px-4 py-3">
                <input type="hidden" name="member" value={m.playerId} />
                <span className="min-w-40 flex-1 font-medium">{m.name}</span>
                <label className="field w-28">
                  {t('squads.shirtNumber')}
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={999}
                    name={`shirt:${m.playerId}`}
                    defaultValue={typed?.[`shirt:${m.playerId}`] ?? m.shirtNumber ?? ''}
                  />
                </label>
                <label className="field w-44">
                  {t('squads.position')}
                  <select
                    // React applies a select's defaultValue only on mount, so a changed one needs a new element.
                    key={position}
                    className="input"
                    name={`position:${m.playerId}`}
                    defaultValue={position}
                  >
                    <option value="">{t('squads.noPosition')}</option>
                    {positions.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 pb-2 text-sm">
                  <input
                    type="checkbox"
                    name="remove"
                    value={m.playerId}
                    aria-label={t('squads.removeFor', { name: m.name })}
                    defaultChecked={removed?.includes(m.playerId)}
                  />
                  {t('squads.remove')}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('squads.save')}
        </button>
      </div>

      {found && (
        <div className="flex flex-col gap-2 border-t border-slate-200 pt-4">
          <h3 className="font-medium">{t('squads.addPlayers')}</h3>
          {found.length === 0 ? (
            <p className="text-slate-600">{t('players.noMatches')}</p>
          ) : (
            <ul
              aria-label={t('squads.results')}
              className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
            >
              {found.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-4 px-4 py-2">
                  {p.name}
                  <button
                    type="submit"
                    name="add"
                    value={p.id}
                    className="btn-secondary"
                    disabled={pending}
                    aria-label={t('squads.addFor', { name: p.name })}
                  >
                    {t('squads.add')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {more && <p className="text-sm text-slate-500">{t('squads.moreResults')}</p>}
        </div>
      )}
    </form>
  );
}
