'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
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
  /** This page's URL: a search is a GET of the whole form to it, so the rows' edits ride along. */
  searchUrl: string;
  /** Edits not saved yet, carried through a search: field values by name, and the ticked removals. */
  draft: { values: Record<string, string>; remove: string[] };
  saved: boolean;
}

/**
 * One form for the whole squad: the search box, rows to edit, tick-to-remove, Save, then
 * the search results with an Add button each. Search comes first, so it is what pressing
 * Enter submits. It is a GET of the whole form (never a save), and the page hands the rows'
 * values back as `draft`, so a search loses no edit. Add saves the rows with one more player.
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
  searchUrl,
  draft,
  saved,
}: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, {});
  const typed = state.values ?? draft.values;
  const removed = state.values ? undefined : draft.remove;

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
          defaultValue={q ?? ''}
          aria-label={t('players.searchLabel')}
          placeholder={t('players.searchLabel')}
          maxLength={100}
        />
        <button type="submit" className="btn" formMethod="get" formAction={searchUrl}>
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
          {members.map((m) => (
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
                  className="input"
                  name={`position:${m.playerId}`}
                  defaultValue={typed?.[`position:${m.playerId}`] ?? m.position ?? ''}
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
          ))}
        </ul>
      )}
      <div>
        <button type="submit" className="btn" disabled={pending}>
          {t('squads.save')}
        </button>
      </div>

      {results && (
        <div className="flex flex-col gap-2 border-t border-slate-200 pt-4">
          <h3 className="font-medium">{t('squads.addPlayers')}</h3>
          {results.length === 0 ? (
            <p className="text-slate-600">{t('players.noMatches')}</p>
          ) : (
            <ul
              aria-label={t('squads.results')}
              className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white"
            >
              {results.map((p) => (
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
          {moreResults && <p className="text-sm text-slate-500">{t('squads.moreResults')}</p>}
        </div>
      )}
    </form>
  );
}
