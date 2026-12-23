import { Prisma } from '@ss/db';
import type { PrismaService } from '../prisma.service';
import type { DeviceAuth } from './device-auth';
import { DevicesService, ORG_BATCH } from './devices.service';

const failure = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: '5' });

describe('DevicesService.update', () => {
  const service = (transaction: jest.Mock) =>
    new DevicesService(
      {
        $transaction: transaction,
        device: { update: jest.fn(), updateMany: jest.fn() },
      } as unknown as PrismaService,
      {} as DeviceAuth,
    );

  it.each(['P2002', 'P2034'])('tries again after %s', async (code) => {
    const transaction = jest.fn().mockRejectedValueOnce(failure(code)).mockResolvedValue([]);
    await service(transaction).update('d', { pushToken: 'ExpoPushToken[a]' });
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  // What Prisma 5 really throws for a deadlock in a batch: no code of its own.
  it('tries again after a deadlock Prisma has no code for', async () => {
    const deadlock = new Prisma.PrismaClientUnknownRequestError(
      'PostgresError { code: "40P01", message: "deadlock detected" }',
      { clientVersion: '5' },
    );
    const transaction = jest.fn().mockRejectedValueOnce(deadlock).mockResolvedValue([]);
    await service(transaction).update('d', { pushToken: 'ExpoPushToken[a]' });
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('gives up after three tries, and at once on anything else', async () => {
    const stuck = jest.fn().mockRejectedValue(failure('P2034'));
    await expect(service(stuck).update('d', {})).rejects.toMatchObject({ code: 'P2034' });
    expect(stuck).toHaveBeenCalledTimes(3);

    const broken = jest.fn().mockRejectedValue(failure('P2010'));
    await expect(service(broken).update('d', {})).rejects.toMatchObject({ code: 'P2010' });
    expect(broken).toHaveBeenCalledTimes(1);
  });
});

describe('DevicesService.follows', () => {
  it('reads the organisations a few at a time', async () => {
    const orgs = Array.from({ length: 25 }, (_, i) => ({
      id: `org${i}`,
      slug: `league-${i}`,
      country: { timezone: 'Africa/Harare' },
      siteSettings: { publishedAt: new Date(), showPlayers: false },
    }));
    let open = 0;
    let most = 0;
    const findMany = async () => {
      most = Math.max(most, ++open);
      await new Promise((done) => setImmediate(done));
      open -= 1;
      return [{ id: 'c' }];
    };
    const prisma = {
      follow: {
        findMany: () =>
          Promise.resolve(
            orgs.map((o) => ({ organisationId: o.id, kind: 'COMPETITION', targetId: 'c' })),
          ),
      },
      organisation: { findMany: () => Promise.resolve(orgs) },
      forOrg: () => ({ competition: { findMany } }),
    } as unknown as PrismaService;

    await expect(new DevicesService(prisma, {} as DeviceAuth).follows('d')).resolves.toHaveLength(
      25,
    );
    expect(ORG_BATCH).toBe(10);
    expect(most).toBe(ORG_BATCH);
  });
});
