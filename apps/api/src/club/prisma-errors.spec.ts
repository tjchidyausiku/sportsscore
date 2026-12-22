import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, type TenantPrismaClient } from '@ss/db';
import type { ClubCtx } from './common';
import { TeamsService } from './teams.service';
import { VenuesService } from './venues.service';

const known = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test' });

function fakeDb(overrides: Record<string, unknown>): TenantPrismaClient {
  return overrides as unknown as TenantPrismaClient;
}

const ctx = (db: TenantPrismaClient): ClubCtx => ({
  db,
  orgId: 'o1',
  userId: 'u1',
  roles: ['OWNER'],
});

const venueDb = (error: unknown) =>
  fakeDb({
    team: { count: async () => 0 },
    fixture: { count: async () => 0 },
    venue: { findUnique: async () => ({ id: 'v1' }) },
    $transaction: async () => {
      throw error;
    },
  });

describe('VenuesService.remove', () => {
  it('maps a P2003 raised by the DB (concurrent insert) to 409 venues.inUse', async () => {
    const err = await new VenuesService()
      .remove(ctx(venueDb(known('P2003'))), 'v1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toEqual({ message: 'venues.inUse' });
  });

  it('maps P2025 (row vanished) to 404 venues.notFound', async () => {
    await expect(
      new VenuesService().remove(ctx(venueDb(known('P2025'))), 'v1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rethrows unknown errors untouched', async () => {
    const boom = new Error('db down');
    await expect(new VenuesService().remove(ctx(venueDb(boom)), 'v1')).rejects.toBe(boom);
  });
});

describe('TeamsService.create', () => {
  const dto = { name: 'A', sport: 'football', gender: 'MEN', homeVenueId: 'v1' } as const;
  const make = (code: string) =>
    fakeDb({
      venue: { findUnique: async () => ({ id: 'v1' }) },
      $transaction: async () => {
        throw known(code);
      },
    });
  const svc = () =>
    new TeamsService(
      { get: () => undefined, list: () => [{ key: 'football' }] } as never,
      { enqueue: async () => undefined } as never,
    );

  it('maps P2002 to 409 teams.duplicate', async () => {
    const err = await svc()
      .create(ctx(make('P2002')), { ...dto })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toEqual({ message: 'teams.duplicate' });
  });

  it('maps P2003 (venue deleted meanwhile) to 404 venues.notFound', async () => {
    const err = await svc()
      .create(ctx(make('P2003')), { ...dto })
      .catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect((err as NotFoundException).getResponse()).toEqual({ message: 'venues.notFound' });
  });
});
