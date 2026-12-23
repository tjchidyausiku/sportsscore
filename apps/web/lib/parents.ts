import type { OrgType, OrgWithRoles, Role } from '@ss/sdk';

/**
 * Parent-picker rules for creating an organisation. They mirror the API's
 * ALLOWED_PARENTS / PARENT_ATTACH_ROLES (apps/api/src/orgs/orgs.service.ts),
 * which stay authoritative; this only avoids offering choices that would fail.
 */

/** Which parent types each org type may hang under (none = top level only). */
export const ALLOWED_PARENT_TYPES: Record<OrgType, readonly OrgType[]> = {
  FEDERATION: [],
  LEAGUE: ['FEDERATION'],
  CLUB: ['LEAGUE', 'FEDERATION'],
};

/** Roles in the parent that may attach a child org to it. */
const PARENT_ATTACH_ROLES: Record<OrgType, readonly Role[]> = {
  FEDERATION: ['OWNER'],
  LEAGUE: ['OWNER', 'LEAGUE_ADMIN'],
  CLUB: [],
};

export interface ParentOption {
  id: string;
  type: OrgType;
  name: string;
}

/** The user's orgs they may attach a child to, given their roles there. */
export function attachableParents<T extends Pick<OrgWithRoles, 'type' | 'roles'>>(
  orgs: readonly T[],
): T[] {
  return orgs.filter((o) => o.roles.some((r) => PARENT_ATTACH_ROLES[o.type].includes(r)));
}

/** Of `parents`, those an org of `type` may hang under. */
export function parentsForType<T extends Pick<OrgWithRoles, 'type'>>(
  type: OrgType,
  parents: readonly T[],
): T[] {
  const allowed = ALLOWED_PARENT_TYPES[type];
  return parents.filter((p) => allowed.includes(p.type));
}
