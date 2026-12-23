import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Prisma,
  prisma,
  PrismaClient,
  tenantPrisma,
  tenantScoped,
  TENANT_EXEMPT,
  TENANT_MODELS,
  TenantScopeError,
} from '../src';

const run = randomUUID().slice(0, 8);

let orgA: string;
let orgB: string;
let userA: string;
let userB: string;
let memA: string;
let memB: string;
let memAinB: string; // userA also belongs to org B

function expectP2025(err: unknown): void {
  expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((err as Prisma.PrismaClientKnownRequestError).code).toBe('P2025');
}

beforeAll(async () => {
  const a = await prisma.organisation.create({
    data: { type: 'CLUB', name: 'Club A', slug: `club-a-${run}`, countryCode: 'ZW' },
  });
  const b = await prisma.organisation.create({
    data: { type: 'LEAGUE', name: 'League B', slug: `league-b-${run}`, countryCode: 'ZW' },
  });
  orgA = a.id;
  orgB = b.id;
  const ua = await prisma.user.create({
    data: { email: `a-${run}@example.com`, passwordHash: 'x', displayName: 'A' },
  });
  const ub = await prisma.user.create({
    data: { email: `b-${run}@example.com`, passwordHash: 'x', displayName: 'B' },
  });
  userA = ua.id;
  userB = ub.id;
  memA = (
    await prisma.membership.create({ data: { userId: userA, organisationId: orgA, role: 'OWNER' } })
  ).id;
  memB = (
    await prisma.membership.create({ data: { userId: userB, organisationId: orgB, role: 'OWNER' } })
  ).id;
});

beforeAll(async () => {
  memAinB = (
    await prisma.membership.create({ data: { userId: userA, organisationId: orgB, role: 'FAN' } })
  ).id;
  await prisma.refreshToken.create({
    data: { userId: userA, familyId: run, tokenHash: `rt-${run}`, expiresAt: new Date() },
  });
});

afterAll(async () => {
  // Memberships/invitations cascade with the organisation.
  await prisma.organisation.deleteMany({ where: { id: { in: [orgA, orgB].filter(Boolean) } } });
  await prisma.user.deleteMany({ where: { id: { in: [userA, userB].filter(Boolean) } } });
  await prisma.$disconnect();
});

describe('seed', () => {
  it('has exactly one ZW country with the global-constraint values', async () => {
    const rows = await prisma.country.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      code: 'ZW',
      name: 'Zimbabwe',
      currencies: ['USD', 'ZWG'],
      defaultCurrency: 'USD',
      locales: ['en', 'sn', 'nd'],
      timezone: 'Africa/Harare',
      phonePrefix: '+263',
      featureFlags: { paidFantasy: false },
    });
  });
});

describe('tenantPrisma', () => {
  describe('TENANT_MODELS registration (read from the Prisma schema)', () => {
    const models = Prisma.dmmf.datamodel.models;
    const hasOrgIdScalar = (name: string) =>
      models
        .find((m) => m.name === name)
        ?.fields.some((f) => f.name === 'organisationId' && f.kind === 'scalar') ?? false;

    it('every model with an organisationId field is a tenant model (or explicitly exempt)', () => {
      const unregistered = models
        .filter((m) => hasOrgIdScalar(m.name))
        .map((m) => m.name)
        .filter(
          (name) =>
            !(TENANT_MODELS as readonly string[]).includes(name) &&
            !(TENANT_EXEMPT as readonly string[]).includes(name),
        );
      // Add the model to TENANT_MODELS in src/index.ts (docs/architecture/tenancy.md).
      expect(unregistered).toEqual([]);
    });

    it('every TENANT_MODELS entry has an organisationId field', () => {
      expect(TENANT_MODELS.filter((name) => !hasOrgIdScalar(name))).toEqual([]);
    });

    it('exempt models really have organisationId and are not also tenant models', () => {
      expect(TENANT_EXEMPT).toEqual([]);
      for (const name of TENANT_EXEMPT) {
        expect(hasOrgIdScalar(name)).toBe(true);
        expect(TENANT_MODELS as readonly string[]).not.toContain(name);
      }
    });

    it('Organisation itself is not a tenant model', () => {
      expect(TENANT_MODELS as readonly string[]).not.toContain('Organisation');
    });
  });

  it("one transaction of the base client holds several organisations' scoped queries", async () => {
    // How the API replaces a phone's follows: one scoped create per organisation,
    // all or nothing.
    const fan = { userId: userB, role: 'PLAYER' as const };
    const inA = () =>
      tenantScoped(prisma, orgA).membership.create({ data: { ...fan, organisationId: orgA } });
    const inB = () =>
      tenantScoped(prisma, orgB).membership.create({ data: { ...fan, organisationId: orgB } });
    const count = () => prisma.membership.count({ where: fan });

    // The second create of A breaks the unique key: B's row must not stay either.
    await expect(prisma.$transaction([inB(), inA(), inA()])).rejects.toMatchObject({
      code: 'P2002',
    });
    expect(await count()).toBe(0);

    await prisma.$transaction([inA(), inB()]);
    expect(await count()).toBe(2);
    await prisma.membership.deleteMany({ where: fan });
  });

  it('findMany returns only the scoped org rows', async () => {
    const rows = await tenantPrisma(orgA).membership.findMany();
    expect(rows.map((r) => r.id)).toEqual([memA]);
  });

  it('findMany ignores a caller-supplied foreign organisationId', async () => {
    const rows = await tenantPrisma(orgA).membership.findMany({ where: { organisationId: orgB } });
    expect(rows.map((r) => r.id)).toEqual([memA]);
  });

  it('findFirst cannot reach a foreign row', async () => {
    expect(await tenantPrisma(orgA).membership.findFirst({ where: { id: memB } })).toBeNull();
  });

  it('findUnique on a foreign id returns null', async () => {
    expect(await tenantPrisma(orgA).membership.findUnique({ where: { id: memB } })).toBeNull();
    expect(await tenantPrisma(orgA).membership.findUnique({ where: { id: memA } })).not.toBeNull();
  });

  it('findUniqueOrThrow on a foreign id throws P2025', async () => {
    await tenantPrisma(orgA)
      .membership.findUniqueOrThrow({ where: { id: memB } })
      .then(
        () => expect.fail('should have thrown'),
        (e: unknown) => expectP2025(e),
      );
  });

  it('count and aggregate are scoped', async () => {
    expect(await tenantPrisma(orgA).membership.count()).toBe(1);
    const agg = await tenantPrisma(orgA).membership.aggregate({ _count: { _all: true } });
    expect(agg._count._all).toBe(1);
  });

  it('update on a foreign id throws P2025 and leaves the row untouched', async () => {
    await tenantPrisma(orgA)
      .membership.update({ where: { id: memB }, data: { role: 'FAN' } })
      .then(
        () => expect.fail('should have thrown'),
        (e: unknown) => expectP2025(e),
      );
    expect((await prisma.membership.findUniqueOrThrow({ where: { id: memB } })).role).toBe('OWNER');
  });

  it('updateMany cannot touch foreign rows', async () => {
    const res = await tenantPrisma(orgA).membership.updateMany({
      where: { id: memB },
      data: { role: 'FAN' },
    });
    expect(res.count).toBe(0);
  });

  it('update cannot move a row to another org', async () => {
    const updated = await tenantPrisma(orgA).membership.update({
      where: { id: memA },
      data: { organisationId: orgB },
    });
    expect(updated.organisationId).toBe(orgA);
  });

  it('delete on a foreign id throws P2025 and leaves the row', async () => {
    await tenantPrisma(orgA)
      .membership.delete({ where: { id: memB } })
      .then(
        () => expect.fail('should have thrown'),
        (e: unknown) => expectP2025(e),
      );
    expect(await prisma.membership.findUnique({ where: { id: memB } })).not.toBeNull();
  });

  it('deleteMany cannot remove foreign rows', async () => {
    const res = await tenantPrisma(orgA).membership.deleteMany({ where: { id: memB } });
    expect(res.count).toBe(0);
  });

  it('create forces organisationId to the scoped org', async () => {
    const inv = await tenantPrisma(orgA).invitation.create({
      data: {
        organisationId: orgB,
        email: `x-${run}@example.com`,
        role: 'FAN',
        tokenHash: `tok-${run}-1`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    expect(inv.organisationId).toBe(orgA);
  });

  it('createMany forces organisationId on every row', async () => {
    await tenantPrisma(orgA).auditLog.createMany({
      data: [
        { organisationId: orgB, action: 'test', entity: 'X', entityId: run },
        { action: 'test', entity: 'X', entityId: run },
      ],
    });
    const rows = await prisma.auditLog.findMany({ where: { entityId: run } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.organisationId === orgA)).toBe(true);
  });

  it('upsert on a foreign unique key rejects and leaves the foreign row untouched', async () => {
    const tokenHash = `tok-${run}-2`;
    await prisma.invitation.create({
      data: {
        organisationId: orgB,
        email: 'b@example.com',
        role: 'FAN',
        tokenHash,
        expiresAt: new Date(),
      },
    });
    // The foreign row matches the unique key but not the tenant, so it must
    // not be updated. Prisma reports the scoped miss as an error (P2025) and
    // the foreign row is left exactly as it was.
    await expect(
      tenantPrisma(orgA).invitation.upsert({
        where: { tokenHash },
        create: {
          organisationId: orgB,
          email: 'a@example.com',
          role: 'FAN',
          tokenHash,
          expiresAt: new Date(),
        },
        update: { email: 'hijacked@example.com' },
      }),
    ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    const foreign = await prisma.invitation.findUniqueOrThrow({ where: { tokenHash } });
    expect(foreign.email).toBe('b@example.com');
    expect(foreign.organisationId).toBe(orgB);
  });

  it('upsert on an own row updates it', async () => {
    const tokenHash = `tok-${run}-3`;
    const created = await tenantPrisma(orgA).invitation.upsert({
      where: { tokenHash },
      create: {
        organisationId: orgA,
        email: 'one@example.com',
        role: 'FAN',
        tokenHash,
        expiresAt: new Date(),
      },
      update: {},
    });
    const updated = await tenantPrisma(orgA).invitation.upsert({
      where: { tokenHash },
      create: {
        organisationId: orgA,
        email: 'unused@example.com',
        role: 'FAN',
        tokenHash,
        expiresAt: new Date(),
      },
      update: { email: 'two@example.com' },
    });
    expect(updated.id).toBe(created.id);
    expect(updated.email).toBe('two@example.com');
  });

  describe('nested relation writes', () => {
    const expectScopeError = async (p: Promise<unknown>) =>
      expect(p).rejects.toBeInstanceOf(TenantScopeError);

    it("rejects deleteMany of the user's memberships in other orgs", async () => {
      await expectScopeError(
        tenantPrisma(orgA).membership.update({
          where: { id: memA },
          data: { user: { update: { memberships: { deleteMany: {} } } } } as never,
        }),
      );
      expect(await prisma.membership.findUnique({ where: { id: memAinB } })).not.toBeNull();
    });

    it('rejects role escalation via nested updateMany', async () => {
      await expectScopeError(
        tenantPrisma(orgA).membership.update({
          where: { id: memA },
          data: {
            user: {
              update: { memberships: { updateMany: { where: {}, data: { role: 'OWNER' } } } },
            },
          } as never,
        }),
      );
      expect((await prisma.membership.findUniqueOrThrow({ where: { id: memAinB } })).role).toBe(
        'FAN',
      );
    });

    it('rejects type-valid nested writes that escape the tenant', async () => {
      await expectScopeError(
        tenantPrisma(orgA).membership.update({
          where: { id: memA },
          data: { user: { update: { refreshTokens: { deleteMany: {} } } } },
        }),
      );
      await expectScopeError(
        tenantPrisma(orgA).membership.update({
          where: { id: memA },
          data: {
            user: {
              update: {
                country: {
                  update: { organisations: { updateMany: { where: {}, data: { name: 'pwned' } } } },
                },
              },
            },
          },
        }),
      );
      expect(await prisma.refreshToken.count({ where: { familyId: run } })).toBe(1);
      expect((await prisma.organisation.findUniqueOrThrow({ where: { id: orgB } })).name).toBe(
        'League B',
      );
    });

    it('rejects nested create and connectOrCreate', async () => {
      await expectScopeError(
        tenantPrisma(orgA).membership.create({
          data: {
            role: 'FAN',
            organisation: { connect: { id: orgA } },
            user: {
              create: { email: `n-${run}@example.com`, passwordHash: 'x', displayName: 'N' },
            },
          },
        }),
      );
      await expectScopeError(
        tenantPrisma(orgA).auditLog.create({
          data: {
            action: 'a',
            entity: 'X',
            entityId: run,
            actor: {
              connectOrCreate: {
                where: { id: userB },
                create: { email: `m-${run}@example.com`, passwordHash: 'x', displayName: 'M' },
              },
            },
          },
        }),
      );
    });

    it('allows a to-one connect and still pins the org', async () => {
      const m = await tenantPrisma(orgA).membership.create({
        data: {
          role: 'PLAYER',
          user: { connect: { id: userB } },
          organisation: { connect: { id: orgB } },
        },
      });
      expect(m.organisationId).toBe(orgA);
      await prisma.membership.delete({ where: { id: m.id } });
    });

    it('update with organisation connect to a foreign org stays in the scoped org', async () => {
      const m = await tenantPrisma(orgA).membership.update({
        where: { id: memA },
        data: { organisation: { connect: { id: orgB } } },
      });
      expect(m.organisationId).toBe(orgA);
    });

    it('updateMany with a foreign organisationId does not move rows', async () => {
      const res = await tenantPrisma(orgA).membership.updateMany({
        where: { id: memA },
        data: { organisationId: orgB },
      });
      expect(res.count).toBe(1);
      expect(
        (await prisma.membership.findUniqueOrThrow({ where: { id: memA } })).organisationId,
      ).toBe(orgA);
    });
  });

  describe('nested reads', () => {
    it('allows including a relation one level deep', async () => {
      const rows = await tenantPrisma(orgA).membership.findMany({ include: { user: true } });
      expect(rows.map((r) => r.user.id)).toEqual([userA]);
    });

    it('rejects includes deeper than one level', async () => {
      await expect(
        tenantPrisma(orgA).membership.findMany({
          include: { user: { include: { memberships: true, refreshTokens: true } } },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
      await expect(
        tenantPrisma(orgA).membership.findMany({
          select: { id: true, user: { select: { email: true, memberships: true } } },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
      await expect(
        tenantPrisma(orgA).membership.findMany({
          include: { user: { select: { _count: true } } },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
    });

    it('rejects to-many relation filters anywhere in where', async () => {
      await expect(
        tenantPrisma(orgA).membership.findMany({
          where: { user: { memberships: { some: { organisationId: orgB } } } },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
      await expect(
        tenantPrisma(orgA).membership.count({
          where: { OR: [{ user: { is: { refreshTokens: { none: {} } } } }] },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
      await expect(
        tenantPrisma(orgA).membership.findMany({
          where: { organisation: { memberships: { every: { role: 'OWNER' } } } },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
    });

    it('allows to-one relation filters on scalar fields', async () => {
      const rows = await tenantPrisma(orgA).membership.findMany({
        where: { user: { email: `a-${run}@example.com` } },
      });
      expect(rows.map((r) => r.id)).toEqual([memA]);
    });

    it('where OR with a foreign organisationId returns no foreign rows', async () => {
      const rows = await tenantPrisma(orgA).membership.findMany({
        where: { OR: [{ organisationId: orgB }] },
      });
      expect(rows).toEqual([]);
    });
  });

  describe('unique-where inputs (cursor, connect)', () => {
    it('rejects a cursor with a to-many relation filter', async () => {
      await expect(
        tenantPrisma(orgA).membership.findMany({
          cursor: {
            id: memA,
            user: { memberships: { some: { organisationId: orgB, role: 'OWNER' } } },
          },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
    });

    it('a cursor on a foreign row id returns no rows', async () => {
      const rows = await tenantPrisma(orgA).membership.findMany({ cursor: { id: memB } });
      expect(rows).toEqual([]);
    });

    it('a cursor on an own row still paginates', async () => {
      const rows = await tenantPrisma(orgA).membership.findMany({ cursor: { id: memA } });
      expect(rows.map((r) => r.id)).toEqual([memA]);
    });

    it('rejects a connect whose unique where filters a to-many relation', async () => {
      await expect(
        tenantPrisma(orgA).membership.create({
          data: {
            role: 'FAN',
            organisation: { connect: { id: orgA } },
            user: { connect: { id: userA, memberships: { some: { organisationId: orgB } } } },
          },
        }),
      ).rejects.toBeInstanceOf(TenantScopeError);
      expect(
        await prisma.membership.count({
          where: { userId: userA, role: 'FAN', organisationId: orgA },
        }),
      ).toBe(0);
    });
  });

  it('does not scope non-tenant models', async () => {
    const orgs = await tenantPrisma(orgA).organisation.findMany({
      where: { id: { in: [orgA, orgB] } },
    });
    expect(orgs).toHaveLength(2);
  });
});

describe('tenantScoped on a separately constructed client', () => {
  const own = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });

  afterAll(async () => {
    await own.$disconnect();
  });

  it('scopes reads exactly like tenantPrisma', async () => {
    const scoped = tenantScoped(own, orgA);
    const viaOwn = await scoped.membership.findMany({ orderBy: { id: 'asc' } });
    const viaShared = await tenantPrisma(orgA).membership.findMany({ orderBy: { id: 'asc' } });
    expect(viaOwn.map((m) => m.id)).toEqual(viaShared.map((m) => m.id));
    expect(viaOwn.every((m) => m.organisationId === orgA)).toBe(true);
    expect(await scoped.membership.findUnique({ where: { id: memB } })).toBeNull();
  });

  it('pins writes and rejects nested writes', async () => {
    const scoped = tenantScoped(own, orgA);
    const res = await scoped.membership.updateMany({ where: { id: memB }, data: { role: 'FAN' } });
    expect(res.count).toBe(0);
    await expect(
      scoped.membership.update({
        where: { id: memA },
        data: { user: { update: { displayName: 'pwned' } } },
      }),
    ).rejects.toBeInstanceOf(TenantScopeError);
  });

  it('rejects an empty organisationId', () => {
    expect(() => tenantScoped(own, '')).toThrow(TenantScopeError);
  });
});
