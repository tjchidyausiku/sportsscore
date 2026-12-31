import 'server-only';
import { ADMIN_ROLES, LINEUP_ROLES, RESULT_ROLES, type OrgWithRoles, type Role } from '@ss/sdk';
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

/** Whether the squad editor and its player search are shown. The API enforces it too. */
export function canEditSquads(roles: readonly Role[]): boolean {
  return roles.some((r) => (LINEUP_ROLES as readonly string[]).includes(r));
}

/** Whether the scorer, the events and the sign-offs of a match are shown. The API enforces it too. */
export function canSeeScoring(roles: readonly Role[]): boolean {
  return roles.some((r) => (LINEUP_ROLES as readonly string[]).includes(r));
}
