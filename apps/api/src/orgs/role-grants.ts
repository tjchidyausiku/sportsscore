import type { Role } from '@ss/db';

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
  SCORER: 0,
  REFEREE: 0,
  PLAYER: 0,
  FAN: 0,
};

/** Whether someone holding `held` in an org may invite a user as `role`. */
export function canGrantRole(held: readonly Role[], role: Role): boolean {
  if (!held.some((r) => (INVITER_ROLES as readonly Role[]).includes(r))) return false;
  const top = Math.max(...held.map((r) => RANK[r]));
  return RANK[role] <= top;
}
