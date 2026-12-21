import { ForbiddenException, NotFoundException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@ss/db';
import type { PrismaService } from '../prisma.service';
import { OrgAccessGuard, type OrgRequest } from './org-access.guard';

const ORG = { id: 'org_1', type: 'CLUB', slug: 'club-one', name: 'Club One' } as const;

function setup(memberships: { role: Role }[], allowed?: Role[]) {
  const findMany = jest
    .fn()
    .mockResolvedValue(memberships.map((m) => ({ role: m.role, organisation: ORG })));
  const tenantDb = { membership: { findMany } };
  const prisma = { forOrg: jest.fn().mockReturnValue(tenantDb) };
  const reflector = new Reflector();
  jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(allowed);
  const guard = new OrgAccessGuard(reflector, prisma as unknown as PrismaService);
  const req = { user: { id: 'user_1' }, params: { orgId: ORG.id } } as unknown as OrgRequest;
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
  return { guard, ctx, req, prisma, tenantDb, findMany };
}

describe('OrgAccessGuard', () => {
  it('sets req.db to the client from PrismaService.forOrg(orgId)', async () => {
    const { guard, ctx, req, prisma, tenantDb, findMany } = setup([{ role: 'OWNER' }]);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(prisma.forOrg).toHaveBeenCalledWith(ORG.id);
    expect(req.db).toBe(tenantDb);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'user_1' } }));
    expect(req.org).toEqual({ ...ORG, roles: ['OWNER'] });
  });

  it('404s a non-member', async () => {
    const { guard, ctx, req } = setup([]);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(NotFoundException);
    expect(req.db).toBeUndefined();
  });

  it('403s a member without an allowed role', async () => {
    const { guard, ctx } = setup([{ role: 'FAN' }], ['OWNER', 'CLUB_ADMIN']);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
