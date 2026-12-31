import { ForbiddenException } from '@nestjs/common';
import type { Role } from '@ss/db';
import type { ClubCtx, TenantTx } from '../club/common';
import { FORBIDDEN } from './org-access.guard';
import { ADMIN_ROLES, RESULT_ROLES, TEAM_ROLES } from './role-grants';

/** The teams someone may act for: write a squad or a lineup. */
export type TeamAccess = { all: true } | { all: false; teamIds: ReadonlySet<string> };

export const hasTeamRole = (roles: readonly Role[]): boolean =>
  roles.some((r) => (TEAM_ROLES as readonly Role[]).includes(r));

/** The teams someone is linked to. A link gives nothing without a team role. */
export async function linkedTeamsOf(
  db: TenantTx,
  userId: string,
  roles: readonly Role[],
): Promise<ReadonlySet<string>> {
  if (!hasTeamRole(roles)) return new Set();
  const links = await db.teamAssignment.findMany({ where: { userId }, select: { teamId: true } });
  return new Set(links.map((l) => l.teamId));
}

/**
 * Admins and neutral scorers act for every team, whatever else they are. A team manager or
 * team scorer acts for the linked teams, anyone else for none. Give it the transaction that
 * writes, once it holds its locks: a link that was removed then counts at once.
 */
export async function teamAccessOf(
  db: TenantTx,
  userId: string,
  roles: readonly Role[],
): Promise<TeamAccess> {
  if (roles.some((r) => (RESULT_ROLES as readonly Role[]).includes(r))) return { all: true };
  return { all: false, teamIds: await linkedTeamsOf(db, userId, roles) };
}

export function mayActFor(access: TeamAccess, teamId: string): boolean {
  return access.all || access.teamIds.has(teamId);
}

/** 403 unless the caller may act for the team. */
export async function requireTeamAccess(tx: TenantTx, ctx: ClubCtx, teamId: string): Promise<void> {
  if (!mayActFor(await teamAccessOf(tx, ctx.userId, ctx.roles), teamId)) {
    throw new ForbiddenException(FORBIDDEN);
  }
}

/**
 * The teams for which someone may let others in with a match code: every one for an admin, the
 * linked ones for a team manager. A neutral scorer has none, whatever `teamAccessOf` says. Reads
 * the roles too; give it the transaction that writes, once it holds its locks.
 */
export async function codeAccessOf(db: TenantTx, userId: string): Promise<TeamAccess> {
  const memberships = await db.membership.findMany({ where: { userId }, select: { role: true } });
  const roles = memberships.map((m) => m.role);
  if (roles.some((r) => (ADMIN_ROLES as readonly Role[]).includes(r))) return { all: true };
  if (!roles.includes('TEAM_MANAGER')) return { all: false, teamIds: new Set() };
  return { all: false, teamIds: await linkedTeamsOf(db, userId, roles) };
}
