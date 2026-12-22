'use server';

import type { SquadMemberInput } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  attemptWith,
  blankToNull,
  invalid,
  langOf,
  readForm,
  type FormState,
} from '@/lib/forms';
import type { SquadDraft, SquadState } from '@/lib/squad';
import { effectiveConfig, isEditable } from '@/lib/table';

export async function createDivision(
  locale: string,
  orgId: string,
  seasonId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const outcome = await attemptWith(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).competitions.createDivision(orgId, seasonId, {
      name: values.name ?? '',
    }),
  );
  if ('failed' in outcome) return outcome.failed;
  redirect(`/${lang}/orgs/${orgId}/divisions/${outcome.result.id}`);
}

/** A shirt number: blank for none, otherwise a whole number from 0 to 999. NaN when it is not one. */
function shirtNumber(value: string | undefined): number | null {
  if (!value) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 999 ? n : Number.NaN;
}

/** The form's unsaved state, read back from what was posted. */
function draftOf(form: FormData, values: Record<string, string>): SquadDraft {
  return {
    values: Object.fromEntries(
      Object.entries(values).filter(([name]) => /^(shirt|position):/.test(name)),
    ),
    remove: form.getAll('remove').filter((id): id is string => typeof id === 'string'),
    q: values.q ?? '',
  };
}

/**
 * The squad form's action. The rows are `member` ids in order, with `shirt:<id>` and
 * `position:<id>`; ticked `remove` boxes take members out. Three submits:
 * - "Search" (`intent=search`) writes nothing: it returns the matching players and the
 *   posted draft, so the form shows them with every edit intact;
 * - an "Add" button saves the rows with that one player added;
 * - Save saves the rows.
 * A failed save returns the draft as well, ticks included.
 */
export async function saveSquad(
  locale: string,
  orgId: string,
  seasonId: string,
  teamId: string,
  _prev: SquadState,
  form: FormData,
): Promise<SquadState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const draft = draftOf(form, values);
  const ids = (name: string) =>
    form.getAll(name).filter((id): id is string => typeof id === 'string');
  const all = ids('member');

  if (values.intent === 'search') {
    if (!draft.q) return { draft };
    const outcome = await attemptWith(lang, values, async () =>
      (await serverApi({ canSetCookies: true })).players.list(orgId, { q: draft.q }),
    );
    if ('failed' in outcome) return { error: outcome.failed.error, draft };
    const found = outcome.result;
    return {
      draft,
      results: found.items
        .filter((p) => !all.includes(p.id))
        .map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}` })),
      moreResults: found.nextCursor !== null,
    };
  }

  const removed = new Set(draft.remove);
  const memberIds = all.filter((id) => !removed.has(id));
  const members: SquadMemberInput[] = [];
  for (const playerId of memberIds) {
    const shirt = shirtNumber(values[`shirt:${playerId}`]);
    if (Number.isNaN(shirt)) return { error: invalid(values).error, draft };
    members.push({
      playerId,
      shirtNumber: shirt,
      position: blankToNull(values[`position:${playerId}`]),
    });
  }
  if (values.add && !memberIds.includes(values.add)) {
    members.push({ playerId: values.add, shirtNumber: null, position: null });
  }
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).competitions.setSquad(
      orgId,
      seasonId,
      teamId,
      members,
    ),
  );
  if (failed) return { error: failed.error, draft };
  const query = new URLSearchParams({ saved: '1' });
  // Adding several players in a row: keep the search they came from.
  if (draft.q) query.set('q', draft.q);
  redirect(`/${lang}/orgs/${orgId}/seasons/${seasonId}/teams/${teamId}?${query}`);
}

/**
 * Saves the posted equations (`expr:<column key>`) on the table in force. The columns,
 * their order and the sort stay as they are; the API checks every equation.
 */
export async function saveTableConfig(
  locale: string,
  orgId: string,
  seasonId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const failed = await attempt(lang, values, async () => {
    const api = await serverApi({ canSetCookies: true });
    const season = await api.competitions.getSeason(orgId, seasonId);
    const [competition, sports] = await Promise.all([
      api.competitions.get(orgId, season.competitionId),
      api.sports.list(),
    ]);
    const sport = sports.find((s) => s.key === competition.sport);
    if (!sport) throw new Error(`Unknown sport ${competition.sport}`);
    const config = effectiveConfig(season, sport);
    return api.competitions.setTableConfig(orgId, seasonId, {
      columns: config.columns.map((column) =>
        isEditable(column)
          ? { ...column, expr: values[`expr:${column.key}`] ?? column.expr }
          : column,
      ),
      sort: config.sort,
    });
  });
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/seasons/${seasonId}/table?saved=1`);
}

/** Back to the sport's default table. */
export async function resetTableConfig(
  locale: string,
  orgId: string,
  seasonId: string,
): Promise<FormState> {
  const lang = langOf(locale);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).competitions.setTableConfig(orgId, seasonId, null),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/seasons/${seasonId}/table?saved=1`);
}
