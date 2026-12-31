import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Role } from '@ss/db';
import { isId } from '../club/common';
import { FORBIDDEN, membershipIn, ORG_NOT_FOUND, type OrgRequest } from '../orgs/org-access.guard';
import { SCORING_ROLES } from '../orgs/role-grants';
import { PrismaService } from '../prisma.service';
import { grantedTeam } from './grants';

/**
 * `OrgAccessGuard` for the routes that record one match (`:fixtureId`): it also lets in who has
 * joined that match with a code. Only for what a stand-in needs: see docs/architecture/tenancy.md.
 * What they may do there is for `rightsOf`, which reads the access again.
 *
 * - a member with one of SCORING_ROLES gets in as before;
 * - so does whoever has joined exactly this match, member or not. Codes are looked up in
 *   :orgId, so another organisation's id finds none;
 * - everybody else gets what `OrgAccessGuard` gives: 404 orgs.notFound, or 403 for a member.
 */
@Injectable()
export class MatchAccessGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<OrgRequest>();
    const { db, org, userId } = await membershipIn(this.prisma, req);
    const scores = org?.roles.some((r) => (SCORING_ROLES as readonly Role[]).includes(r));
    const { fixtureId } = req.params;
    if (!scores && !(isId(fixtureId) && (await grantedTeam(db, userId, fixtureId)))) {
      throw org ? new ForbiddenException(FORBIDDEN) : new NotFoundException(ORG_NOT_FOUND);
    }
    req.db = db;
    req.org = org ?? { ...(await this.organisation(req.params.orgId as string)), roles: [] };
    return true;
  }

  private async organisation(id: string) {
    const org = await this.prisma.organisation.findUnique({
      where: { id },
      select: { id: true, type: true, slug: true, name: true },
    });
    // Deleted in this moment.
    if (!org) throw new NotFoundException(ORG_NOT_FOUND);
    return org;
  }
}
