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

/**
 * Replaces the team's squad with the rows of the form (`member` ids in order, with
 * `shirt:<id>` and `position:<id>`). Ticked `remove` boxes take members out; an "Add"
 * button submits the same form, so the rows are saved with that one player added and
 * nothing typed is lost. No member the form shows is dropped unless it was ticked.
 */
export async function saveSquad(
  locale: string,
  orgId: string,
  seasonId: string,
  teamId: string,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const ids = (name: string) =>
    form.getAll(name).filter((id): id is string => typeof id === 'string');
  const removed = new Set(ids('remove'));
  const memberIds = ids('member').filter((id) => !removed.has(id));
  const members: SquadMemberInput[] = [];
  for (const playerId of memberIds) {
    const shirt = shirtNumber(values[`shirt:${playerId}`]);
    if (Number.isNaN(shirt)) return invalid(values);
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
  if (failed) return failed;
  const query = new URLSearchParams({ saved: '1' });
  // Adding several players in a row: keep the search they came from.
  if (values.q) query.set('q', values.q);
  redirect(`/${lang}/orgs/${orgId}/seasons/${seasonId}/teams/${teamId}?${query}`);
}
