import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { OrgType, Role, TenantPrismaClient } from '@ss/db';
import type { AuthedRequest } from '../auth/current-user.decorator';
import { PrismaService } from '../prisma.service';
import { ROLES_KEY } from './roles.decorator';

export const ORG_NOT_FOUND = { message: 'orgs.notFound' };
export const FORBIDDEN = { message: 'orgs.forbidden' };

/** The organisation a guarded request is scoped to, and the caller's roles in it. */
export interface OrgContext {
  id: string;
  type: OrgType;
  slug: string;
  name: string;
  roles: Role[];
}

export type OrgRequest = AuthedRequest & { org?: OrgContext; db?: TenantPrismaClient };

/**
 * The caller's membership of :orgId, and the client scoped to it; `org` is null without one.
 * Decides nothing: that is for the guards. 404 for what cannot be an id.
 */
export async function membershipIn(
  prisma: PrismaService,
  req: OrgRequest,
): Promise<{ db: TenantPrismaClient; org: OrgContext | null; userId: string }> {
  if (!req.user) throw new Error('This guard must run after JwtGuard');
  const userId = req.user.id;
  const orgId = req.params.orgId;
  if (typeof orgId !== 'string' || orgId.length === 0 || orgId.length > 64) {
    throw new NotFoundException(ORG_NOT_FOUND);
  }
  const db = prisma.forOrg(orgId);
  const memberships = await db.membership.findMany({
    where: { userId },
    select: {
      role: true,
      organisation: { select: { id: true, type: true, slug: true, name: true } },
    },
  });
  const first = memberships[0];
  const org = first && { ...first.organisation, roles: memberships.map((m) => m.role) };
  return { db, org: org ?? null, userId };
}

/**
 * Tenancy gate for every `/orgs/:orgId/...` route. Use after JwtGuard:
 * `@UseGuards(JwtGuard, OrgAccessGuard)`, optionally with `@Roles(...)`.
 *
 * - no membership in :orgId (or no such org) -> 404 orgs.notFound, identical
 *   either way so other tenants' org ids are not revealed;
 * - member without an allowed role -> 403;
 * - otherwise sets `req.org` and `req.db = prisma.forOrg(orgId)` (PrismaService's pool). Handlers must
 *   reach tenant models only through `req.db` (see @OrgDb()).
 */
@Injectable()
export class OrgAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<OrgRequest>();
    const { db, org } = await membershipIn(this.prisma, req);
    if (!org) throw new NotFoundException(ORG_NOT_FOUND);

    const allowed = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (allowed && !org.roles.some((r) => allowed.includes(r))) {
      throw new ForbiddenException(FORBIDDEN);
    }

    req.org = org;
    req.db = db;
    return true;
  }
}

function fromRequest<K extends 'org' | 'db'>(
  ctx: ExecutionContext,
  key: K,
): NonNullable<OrgRequest[K]> {
  const value = ctx.switchToHttp().getRequest<OrgRequest>()[key];
  if (!value) throw new Error(`@${key} used on a route without OrgAccessGuard`);
  return value as NonNullable<OrgRequest[K]>;
}

/** The org resolved by OrgAccessGuard. */
export const CurrentOrg = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): OrgContext => fromRequest(ctx, 'org'),
);

/** The tenant-scoped Prisma client for the guarded org. */
export const OrgDb = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): TenantPrismaClient => fromRequest(ctx, 'db'),
);
