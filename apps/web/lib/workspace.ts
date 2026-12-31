import 'server-only';
import {
  ADMIN_ROLES,
  INVITER_ROLES,
  RESULT_ROLES,
  SCORING_ROLES,
  type OrgWithRoles,
  type Role,
} from '@ss/sdk';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { serverApi } from './api';
import { orLogin } from './guard';

/**
 * The org of a workspace URL, with the caller's roles. Looked up among the
 * caller's own orgs, so an unknown id and someone else's org are the same
 * not-found. Cached per request: the layout and the page share one call.
 */
export const loadOrg = cache(async (locale: string, orgId: string): Promise<OrgWithRoles> => {
  const api = await serverApi();
  const orgs = await orLogin(locale, () => api.orgs.list());
  const org = orgs.find((o) => o.id === orgId);
  if (!org) notFound();
  return org;
});

/** Whether create, edit and archive controls are shown. The API enforces it too. */
export function canManage(roles: readonly Role[]): boolean {
  return roles.some((r) => (ADMIN_ROLES as readonly string[]).includes(r));
}

/** Whether the result form and Clear result are shown. The API enforces it too. */
export function canEnterResults(roles: readonly Role[]): boolean {
  return roles.some((r) => (RESULT_ROLES as readonly string[]).includes(r));
}

/**
 * Whether the squad editor of a team and its player search are shown: a team manager has
 * them for linked teams only. The API enforces it too.
 */
export function canEditSquad(
  { roles, teamIds }: Pick<OrgWithRoles, 'roles' | 'teamIds'>,
  teamId: string,
): boolean {
  return canEnterResults(roles) || (roles.includes('TEAM_MANAGER') && teamIds.includes(teamId));
}

/** Whether the People page is shown: members, their roles and teams. The API enforces it too. */
export function canSeePeople(roles: readonly Role[]): boolean {
  return roles.some((r) => (INVITER_ROLES as readonly string[]).includes(r));
}

/**
 * Whether the match codes of a match between these teams are shown: a team manager has them for
 * matches of linked teams, and gets those teams only. The API enforces it too.
 */
export function canGiveCodes(
  { roles, teamIds }: Pick<OrgWithRoles, 'roles' | 'teamIds'>,
  sides: readonly string[],
): boolean {
  return (
    canManage(roles) || (roles.includes('TEAM_MANAGER') && sides.some((id) => teamIds.includes(id)))
  );
}

/**
 * Whether the scorer, the events and the sign-offs of a match between these teams are shown:
 * a team role has them for the matches of linked teams only. The API enforces it too.
 */
export function canSeeScoring(
  { roles, teamIds }: Pick<OrgWithRoles, 'roles' | 'teamIds'>,
  sides: readonly string[],
): boolean {
  if (canEnterResults(roles)) return true;
  const records = roles.some((r) => (SCORING_ROLES as readonly string[]).includes(r));
  return records && sides.some((id) => teamIds.includes(id));
}
