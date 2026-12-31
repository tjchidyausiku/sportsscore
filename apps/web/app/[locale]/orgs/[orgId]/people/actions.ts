'use server';

import { ROLES, SCORING_ROLES, type Role } from '@ss/sdk';
import { redirect } from 'next/navigation';
import { serverApi } from '@/lib/api';
import {
  attempt,
  invalid,
  langOf,
  oneOf,
  readForm,
  type EntriesState,
  type FormState,
  type InviteState,
} from '@/lib/forms';

const tickedTeams = (form: FormData): string[] =>
  form.getAll('teamId').filter((id): id is string => typeof id === 'string');

/** Emails an invitation. The API checks the role, and that the teams fit it. */
export async function invitePerson(
  locale: string,
  orgId: string,
  _prev: InviteState,
  form: FormData,
): Promise<InviteState> {
  const lang = langOf(locale);
  const values = readForm(form);
  const teamIds = tickedTeams(form);
  const role = oneOf(values.role, ROLES);
  if (!role) return { ...invalid(values), teamIds };
  const failed = await attempt(lang, values, async () =>
    (await serverApi({ canSetCookies: true })).orgs.invite(orgId, {
      email: values.email ?? '',
      role,
      teamIds,
    }),
  );
  if (failed) return { ...failed, teamIds };
  redirect(`/${lang}/orgs/${orgId}/people?sent=1`);
}

/** Links the member to the ticked teams, and to no other. */
export async function saveMemberTeams(
  locale: string,
  orgId: string,
  userId: string,
  _prev: EntriesState,
  form: FormData,
): Promise<EntriesState> {
  const lang = langOf(locale);
  const teamIds = tickedTeams(form);
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).orgs.setMemberTeams(orgId, userId, teamIds),
  );
  if (failed) return { error: failed.error, teamIds };
  redirect(`/${lang}/orgs/${orgId}/people?saved=1`);
}

/** Asks first about a role that records: what the member knows of match codes outlives it. */
export async function removeRole(
  locale: string,
  orgId: string,
  userId: string,
  role: Role,
  _prev: FormState,
  form: FormData,
): Promise<FormState> {
  const lang = langOf(locale);
  const records = (SCORING_ROLES as readonly Role[]).includes(role);
  if (records && form.get('confirm') !== 'yes') return { asks: true };
  const failed = await attempt(lang, {}, async () =>
    (await serverApi({ canSetCookies: true })).orgs.removeMemberRole(orgId, userId, role),
  );
  if (failed) return failed;
  redirect(`/${lang}/orgs/${orgId}/people`);
}
