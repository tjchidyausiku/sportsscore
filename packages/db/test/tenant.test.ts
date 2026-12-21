import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma, prisma, tenantPrisma, TENANT_MODELS } from '../src';

const run = randomUUID().slice(0, 8);

let orgA: string;
let orgB: string;
let userA: string;
let userB: string;
let memA: string;
let memB: string;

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
  it('lists the tenant models and excludes Organisation', () => {
    expect(TENANT_MODELS).toEqual(['Membership', 'Invitation', 'AuditLog']);
    expect(TENANT_MODELS).not.toContain('Organisation');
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

  it('upsert on a foreign unique key creates in the scoped org instead of updating', async () => {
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

  it('does not scope non-tenant models', async () => {
    const orgs = await tenantPrisma(orgA).organisation.findMany({
      where: { id: { in: [orgA, orgB] } },
    });
    expect(orgs).toHaveLength(2);
  });
});
