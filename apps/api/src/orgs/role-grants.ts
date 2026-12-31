import type { OrgType, Role } from '@ss/db';

/** Roles that may send invitations into an organisation. */
export const INVITER_ROLES = [
  'OWNER',
  'LEAGUE_ADMIN',
  'CLUB_ADMIN',
] as const satisfies readonly Role[];

/**
 * Authority rank used for grants: an inviter may grant roles at or below their
 * highest rank. Every non-admin role shares the lowest rank.
 */
const RANK: Record<Role, number> = {
  OWNER: 3,
  LEAGUE_ADMIN: 2,
  CLUB_ADMIN: 1,
  TEAM_MANAGER: 0,
  TEAM_SCORER: 0,
  SCORER: 0,
  REFEREE: 0,
  PLAYER: 0,
  FAN: 0,
};

/** Whether someone holding `held` in an org may invite a user as `role`, or take that role away. */
export function canGrantRole(held: readonly Role[], role: Role): boolean {
  if (!held.some((r) => (INVITER_ROLES as readonly Role[]).includes(r))) return false;
  const top = Math.max(...held.map((r) => RANK[r]));
  return RANK[role] <= top;
}

/** Admin roles only make sense in some org types; every other role fits any org. */
const ROLE_ORG_TYPES: Partial<Record<Role, readonly OrgType[]>> = {
  LEAGUE_ADMIN: ['LEAGUE', 'FEDERATION'],
  CLUB_ADMIN: ['CLUB'],
};

/** Whether `role` may be held in an org of type `orgType`. */
export function roleFitsOrgType(role: Role, orgType: OrgType): boolean {
  const allowed = ROLE_ORG_TYPES[role];
  return allowed === undefined || allowed.includes(orgType);
}

/** Roles that manage competition data (venues, teams, players, fixtures). */
export const ADMIN_ROLES = [
  'OWNER',
  'LEAGUE_ADMIN',
  'CLUB_ADMIN',
] as const satisfies readonly Role[];

/** Roles that may enter results: admins plus scorers. */
export const RESULT_ROLES = [...ADMIN_ROLES, 'SCORER'] as const satisfies readonly Role[];

/** Roles that may set lineups, and who may see players' dates of birth. */
export const LINEUP_ROLES = [
  ...ADMIN_ROLES,
  'TEAM_MANAGER',
  'SCORER',
] as const satisfies readonly Role[];

/** Roles that act only for the teams they are linked to: see `team-access.ts`. */
export const TEAM_ROLES = ['TEAM_MANAGER', 'TEAM_SCORER'] as const satisfies readonly Role[];

/**
 * Roles that record a match, a team role for its own side only. TEAM_SCORER is not in
 * LINEUP_ROLES: it edits no squads and sees no dates of birth.
 */
export const SCORING_ROLES = [...LINEUP_ROLES, 'TEAM_SCORER'] as const satisfies readonly Role[];

/** Roles that may make match codes, a team manager for linked teams only: see `codeAccessOf`. */
export const CODE_ROLES = [...ADMIN_ROLES, 'TEAM_MANAGER'] as const satisfies readonly Role[];
