import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma, prisma, TENANT_MODELS, tenantScoped, TenantScopeError } from '../src';

const run = randomUUID().slice(0, 8);
let orgA: string;
let orgB: string;
let venueA: string;
let venueB: string;
let teamA: string;

const scoped = () => tenantScoped(prisma, orgA);

async function rejects(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected rejection');
}

function expectScopeError(e: unknown): void {
  expect(e).toBeInstanceOf(TenantScopeError);
  expect((e as Error).message).toMatch(/scalar id/);
}

beforeAll(async () => {
  orgA = (
    await prisma.organisation.create({
      data: { type: 'CLUB', name: 'CA', slug: `ca-${run}`, countryCode: 'ZW' },
    })
  ).id;
  orgB = (
    await prisma.organisation.create({
      data: { type: 'CLUB', name: 'CB', slug: `cb-${run}`, countryCode: 'ZW' },
    })
  ).id;
  venueA = (await prisma.venue.create({ data: { organisationId: orgA, name: 'VA' } })).id;
  venueB = (await prisma.venue.create({ data: { organisationId: orgB, name: 'VB' } })).id;
  teamA = (
    await prisma.team.create({
      data: { organisationId: orgA, name: 'TA', sport: 'football', gender: 'MEN' },
    })
  ).id;
});

afterAll(async () => {
  await prisma.organisation.deleteMany({ where: { id: { in: [orgA, orgB] } } });
  await prisma.$disconnect();
});

const teamOrg = async () => (await prisma.team.findUniqueOrThrow({ where: { id: teamA } })).organisationId;

describe('scoped client rejects relation writes that target tenant models', () => {
  for (const [label, venue] of [
    ['foreign', () => venueB],
    ['same-org', () => venueA],
  ] as const) {
    it(`update with a ${label} connect`, async () => {
      const e = await rejects(
        scoped().team.update({ where: { id: teamA }, data: { homeVenue: { connect: { id: venue() } } } }),
      );
      expectScopeError(e);
      expect(await teamOrg()).toBe(orgA);
    });
    it(`create with a ${label} connect`, async () => {
      const e = await rejects(
        scoped().team.create({
          data: { name: `n-${label}`, sport: 'football', gender: 'MEN', homeVenue: { connect: { id: venue() } } },
        } as never),
      );
      expectScopeError(e);
    });
    it(`upsert (create branch) with a ${label} connect`, async () => {
      const e = await rejects(
        scoped().team.upsert({
          where: { id: 'missing' },
          create: { name: `u-${label}`, sport: 'football', gender: 'MEN', homeVenue: { connect: { id: venue() } } },
          update: {},
        } as never),
      );
      expectScopeError(e);
    });
    it(`upsert (update branch) with a ${label} connect`, async () => {
      const e = await rejects(
        scoped().team.upsert({
          where: { id: teamA },
          create: { name: 'x', sport: 'football', gender: 'MEN' },
          update: { homeVenue: { connect: { id: venue() } } },
        } as never),
      );
      expectScopeError(e);
      expect(await teamOrg()).toBe(orgA);
    });
  }

  it('rejects disconnect and set-style writes too', async () => {
    const e = await rejects(
      scoped().team.update({ where: { id: teamA }, data: { homeVenue: { disconnect: true } } } as never),
    );
    expectScopeError(e);
  });

  it('rejects updateMany relation writes', async () => {
    const e = await rejects(
      scoped().team.updateMany({ data: { homeVenue: { connect: { id: venueA } } } } as never),
    );
    expectScopeError(e);
  });

  it('rejects them on a non-tenant model (Organisation) as well', async () => {
    const e = await rejects(
      scoped().organisation.update({
        where: { id: orgA },
        data: { venues: { connect: { id: venueB } } },
      } as never),
    );
    expectScopeError(e);
  });

  it('still allows connect to non-tenant models', async () => {
    const u = await prisma.user.create({
      data: { email: `c-${run}@example.com`, passwordHash: 'x', displayName: 'C' },
    });
    try {
      const m = await scoped().membership.create({
        data: { role: 'FAN', user: { connect: { id: u.id } } },
      } as never);
      expect((m as { organisationId: string }).organisationId).toBe(orgA);
    } finally {
      await prisma.user.delete({ where: { id: u.id } });
    }
  });
});

describe('scalar foreign keys on the scoped client', () => {
  it('a foreign venue id fails with P2003 and leaves the org alone', async () => {
    const e = await rejects(scoped().team.update({ where: { id: teamA }, data: { homeVenueId: venueB } }));
    expect(e).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((e as Prisma.PrismaClientKnownRequestError).code).toBe('P2003');
    expect(await teamOrg()).toBe(orgA);
  });
  it('a same-org venue id works, and null clears it', async () => {
    const set = await scoped().team.update({ where: { id: teamA }, data: { homeVenueId: venueA } });
    expect(set.homeVenueId).toBe(venueA);
    const cleared = await scoped().team.update({ where: { id: teamA }, data: { homeVenueId: null } });
    expect(cleared.homeVenueId).toBeNull();
    expect(cleared.organisationId).toBe(orgA);
  });
});

describe('DMMF: relations between tenant models are composite on organisationId', () => {
  it('uses fields [organisationId, xId] -> references [organisationId, id]', () => {
    const tenant = new Set<string>(TENANT_MODELS);
    const bad: string[] = [];
    let checked = 0;
    for (const m of Prisma.dmmf.datamodel.models) {
      if (!tenant.has(m.name)) continue;
      for (const f of m.fields) {
        if (f.kind !== 'object' || !tenant.has(f.type)) continue;
        if (!f.relationFromFields || f.relationFromFields.length === 0) continue; // back-reference side
        checked++;
        const from = f.relationFromFields;
        const to = f.relationToFields ?? [];
        if (from.length !== 2 || from[0] !== 'organisationId' || to[0] !== 'organisationId' || to[1] !== 'id') {
          bad.push(`${m.name}.${f.name}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});
