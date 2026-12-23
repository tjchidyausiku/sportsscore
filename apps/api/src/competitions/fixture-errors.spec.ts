import { NotFoundException } from '@nestjs/common';
import { Prisma, type TenantPrismaClient } from '@ss/db';
import type { ClubCtx } from '../club/common';
import { FixturesService } from './fixtures.service';

const fk = (field: string) =>
  new Prisma.PrismaClientKnownRequestError('fk', {
    code: 'P2003',
    clientVersion: 'test',
    meta: { field_name: field },
  });

const VENUE_FK = 'Fixture_organisationId_venueId_fkey (index)';
const TEAM_FK = 'Fixture_organisationId_homeTeamId_fkey (index)';

function ctx(error: unknown): ClubCtx {
  const db = {
    organisation: { findUniqueOrThrow: async () => ({ country: { timezone: 'Africa/Harare' } }) },
    $transaction: async () => {
      throw error;
    },
  };
  return { db: db as unknown as TenantPrismaClient, orgId: 'o1', userId: 'u1', roles: ['OWNER'] };
}

const body = {
  round: 1,
  homeTeamId: 'a',
  awayTeamId: 'b',
  kickoffDate: '2027-05-01',
  kickoffTime: '14:30',
};
const gen = {
  doubleRound: false,
  firstRoundDate: '2027-03-06',
  daysBetweenRounds: 7,
  kickoffTime: '15:00',
  useHomeVenues: true,
};
const keyOf = (e: unknown) => (e as NotFoundException).getResponse();

describe('fixture writes: a foreign key that fails because a row vanished', () => {
  const svc = () =>
    new FixturesService({ enqueue: async () => undefined } as never, {} as never, {} as never);

  it.each([
    ['update', (e: unknown) => svc().update(ctx(e), 'f1', { venueId: 'v1' })],
    ['create', (e: unknown) => svc().create(ctx(e), 'd1', body)],
    ['generate', (e: unknown) => svc().generate(ctx(e), 'd1', gen)],
  ])('%s: the venue constraint is 404 venues.notFound', async (_n, call) => {
    const err = await call(fk(VENUE_FK)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(keyOf(err)).toEqual({ message: 'venues.notFound' });
  });

  it.each([
    ['update', (e: unknown) => svc().update(ctx(e), 'f1', { venueId: 'v1' })],
    ['create', (e: unknown) => svc().create(ctx(e), 'd1', body)],
    ['generate', (e: unknown) => svc().generate(ctx(e), 'd1', gen)],
  ])('%s: a team constraint is 404 teams.notFound', async (_n, call) => {
    const err = await call(fk(TEAM_FK)).catch((e: unknown) => e);
    expect(keyOf(err)).toEqual({ message: 'teams.notFound' });
  });
});
