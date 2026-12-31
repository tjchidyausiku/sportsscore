import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Role } from '@ss/db';
import { normaliseEmail } from '../auth/email';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { canGrantRole, SCORING_ROLES } from './role-grants';
import { codeAccessOf, hasTeamRole } from './team-access';

export interface MemberView {
  userId: string;
  displayName: string;
  email: string;
  roles: Role[];
  /** The linked teams, archived ones too. */
  teamIds: string[];
}

const MEMBER_NOT_FOUND = 'members.notFound';
const TEAM_NOT_FOUND = 'teams.notFound';

/**
 * Takes the organisation's row lock until the transaction ends. Whatever changes the roles or
 * links of members does this first, so that two owners cannot remove each other at once and no
 * link is made for a role that is being removed. So does whatever writes or deletes match codes
 * and what they gave, since those end with a role or a link.
 *
 * Lock order: the organisation, then the divisions by id, then the fixture. A transaction that
 * needs this lock takes it before any of the others.
 */
export async function lockMembers(tx: TenantTx, orgId: string): Promise<void> {
  await tx.organisation.update({ where: { id: orgId }, data: { updatedAt: new Date() } });
}

/**
 * The given teams, each once. All must be in this organisation (404), and an archived one can
 * only stay linked (400).
 */
export async function linkableTeams(
  db: TenantTx,
  teamIds: readonly string[],
  linked: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const wanted = [...new Set(teamIds)];
  if (!wanted.every(isId)) throw notFound(TEAM_NOT_FOUND);
  const teams = await db.team.findMany({
    where: { id: { in: wanted } },
    select: { id: true, archivedAt: true },
  });
  if (teams.length !== wanted.length) throw notFound(TEAM_NOT_FOUND);
  if (teams.some((t) => t.archivedAt !== null && !linked.has(t.id))) {
    throw new BadRequestException({ message: 'teams.archived' });
  }
  return wanted;
}

/**
 * Ends what somebody could undo the removal of a role or a link with. Call it under `lockMembers`,
 * once the roles and links are as they will be.
 *
 * - The match codes that they made for teams they may make none for any more. Whoever else has
 *   joined with one stays in, so that a match that is being recorded goes on.
 * - What codes gave them: for the `unlinked` teams, or in every match here (`'all'`) once they lose
 *   a role that records, or their last one. Taking such a role away takes recording away.
 * - With each such access the open code of that match and team, whoever made it: they know it, and
 *   would come back in with it.
 */
async function endCodes(tx: TenantTx, userId: string, unlinked: string[] | 'all'): Promise<void> {
  const access = await codeAccessOf(tx, userId);
  if (!access.all) {
    const teamId = { notIn: [...access.teamIds] };
    await tx.matchJoinCode.deleteMany({ where: { createdById: userId, teamId } });
  }
  const teamId = unlinked === 'all' ? undefined : { in: unlinked };
  const grants = await tx.matchGrant.findMany({
    where: { userId, teamId },
    select: { fixtureId: true, teamId: true },
  });
  if (grants.length === 0) return;
  await tx.matchJoinCode.deleteMany({ where: { OR: grants } });
  await tx.matchGrant.deleteMany({ where: { userId, teamId } });
}

@Injectable()
export class MembersService {
  /** Everyone who holds a role in the organisation, by name. */
  list(ctx: ClubCtx): Promise<MemberView[]> {
    return this.read(ctx.db);
  }

  private async read(db: TenantTx, userId?: string): Promise<MemberView[]> {
    const memberships = await db.membership.findMany({
      where: { userId },
      select: {
        userId: true,
        role: true,
        user: { select: { displayName: true, email: true } },
      },
      orderBy: [
        { user: { displayName: 'asc' } },
        { userId: 'asc' },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
    });
    const links = await db.teamAssignment.findMany({
      where: { userId },
      select: { userId: true, teamId: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const members = new Map<string, MemberView>();
    for (const { userId: id, role, user } of memberships) {
      const member = members.get(id);
      if (member) member.roles.push(role);
      else members.set(id, { userId: id, ...user, roles: [role], teamIds: [] });
    }
    for (const link of links) members.get(link.userId)?.teamIds.push(link.teamId);
    return [...members.values()];
  }

  /** The member's roles, and a filter for the invitations they could still accept here. */
  private async holder(tx: TenantTx, userId: string) {
    if (!isId(userId)) throw notFound(MEMBER_NOT_FOUND);
    const held = await tx.membership.findMany({
      where: { userId },
      select: { role: true, user: { select: { email: true } } },
    });
    const [first] = held;
    if (!first) throw notFound(MEMBER_NOT_FOUND);
    return {
      roles: held.map((m) => m.role),
      openInvitations: { email: normaliseEmail(first.user.email), acceptedAt: null },
    };
  }

  /**
   * Replaces the teams a member is linked to. Only a team role can have any. The other teams
   * also leave the member's open invitations, which would link them again: see `endCodes` too.
   */
  async setTeams(ctx: ClubCtx, userId: string, teamIds: readonly string[]): Promise<MemberView> {
    try {
      return await ctx.db.$transaction(async (tx) => {
        await lockMembers(tx, ctx.orgId);
        const { roles, openInvitations } = await this.holder(tx, userId);
        if (teamIds.length > 0 && !hasTeamRole(roles)) {
          throw new BadRequestException({ message: 'members.noTeamRole' });
        }
        const links = await tx.teamAssignment.findMany({
          where: { userId },
          select: { teamId: true },
        });
        const linked = new Set(links.map((l) => l.teamId));
        const wanted = await linkableTeams(tx, teamIds, linked);
        await tx.teamAssignment.deleteMany({ where: { userId, teamId: { notIn: wanted } } });
        await tx.teamAssignment.createMany({
          data: wanted
            .filter((teamId) => !linked.has(teamId))
            .map((teamId) => ({ organisationId: ctx.orgId, teamId, userId })),
        });
        await endCodes(
          tx,
          userId,
          [...linked].filter((teamId) => !wanted.includes(teamId)),
        );
        let invitationsChanged = 0;
        const open = await tx.invitation.findMany({
          where: openInvitations,
          select: { id: true, teamIds: true },
        });
        for (const { id, teamIds: invited } of open) {
          const left = invited.filter((teamId) => wanted.includes(teamId));
          if (left.length === invited.length) continue;
          const { count } = await tx.invitation.updateMany({
            where: { id },
            data: { teamIds: left },
          });
          invitationsChanged += count;
        }
        await audit(tx, ctx, 'member.teams', 'User', userId, {
          teamIds: wanted,
          invitationsChanged,
        });
        const [member] = await this.read(tx, userId);
        if (!member) throw notFound(MEMBER_NOT_FOUND);
        return member;
      });
    } catch (err) {
      // A team deleted since it was looked up.
      if (prismaCode(err) === 'P2003') throw notFound(TEAM_NOT_FOUND);
      throw err;
    }
  }

  /**
   * Takes one role away. With the last team role go the links, with the last role the
   * membership. Every open invitation of the member goes too, whatever its role: with one they
   * kept, or sent to themselves, they could undo the removal. For match codes see `endCodes`.
   */
  async removeRole(ctx: ClubCtx, userId: string, name: string): Promise<void> {
    const role = Object.values(Role).find((r) => r === name);
    if (role && !canGrantRole(ctx.roles, role)) {
      throw new ForbiddenException({ message: 'members.roleAboveYours' });
    }
    await ctx.db.$transaction(async (tx) => {
      await lockMembers(tx, ctx.orgId);
      const { roles, openInvitations } = await this.holder(tx, userId);
      if (!role || !roles.includes(role)) throw notFound('members.roleNotFound');
      if (role === 'OWNER' && (await tx.membership.count({ where: { role } })) === 1) {
        throw new ConflictException({ message: 'members.lastOwner' });
      }
      await tx.membership.deleteMany({ where: { userId, role } });
      const left = roles.filter((r) => r !== role);
      if (!hasTeamRole(left)) await tx.teamAssignment.deleteMany({ where: { userId } });
      const recorded = (SCORING_ROLES as readonly Role[]).includes(role);
      await endCodes(tx, userId, recorded || left.length === 0 ? 'all' : []);
      const cancelled = await tx.invitation.deleteMany({ where: openInvitations });
      await audit(tx, ctx, 'member.removeRole', 'User', userId, {
        role,
        invitationsCancelled: cancelled.count,
      });
    });
  }
}
