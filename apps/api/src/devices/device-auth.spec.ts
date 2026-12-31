import { createHash } from 'node:crypto';
import type { PrismaService } from '../prisma.service';
import { DeviceAuth, MAX_REMEMBERED, REMEMBER_MS, SEEN_EVERY_MS } from './device-auth';

const NOW = Date.UTC(2026, 6, 1, 12);
const SECRET = 'a'.repeat(43);
const OTHER = 'b'.repeat(43);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/** A database of phones that all have SECRET, last seen at `lastSeenAt`. */
function fakePrisma(lastSeenAt = new Date(NOW)) {
  const findUnique = jest.fn(({ where }: { where: { id: string } }) =>
    Promise.resolve(where.id === 'gone' ? null : { secretHash: hash(SECRET), lastSeenAt }),
  );
  const updateMany = jest.fn(() => Promise.resolve({ count: 1 }));
  const prisma = { device: { findUnique, updateMany } } as unknown as PrismaService;
  return { prisma, findUnique, updateMany };
}

describe('DeviceAuth', () => {
  let now: number;
  beforeEach(() => {
    now = NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    undefined,
    7,
    ['phone.' + SECRET],
    '',
    'phone',
    `.${SECRET}`,
    'phone.short',
    `phone.${SECRET}.x`,
    `${'p'.repeat(65)}.${SECRET}`,
  ])('refuses %j without asking the database', async (header) => {
    const { prisma, findUnique } = fakePrisma();
    await expect(new DeviceAuth(prisma).verify(header)).resolves.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('refuses a wrong secret and an unknown phone', async () => {
    const auth = new DeviceAuth(fakePrisma().prisma);
    await expect(auth.verify(`phone.${OTHER}`)).resolves.toBeNull();
    await expect(auth.verify(`gone.${SECRET}`)).resolves.toBeNull();
  });

  it('remembers a credential for a minute', async () => {
    const { prisma, findUnique } = fakePrisma();
    const auth = new DeviceAuth(prisma);
    await expect(auth.verify(`phone.${SECRET}`)).resolves.toBe('phone');
    now += REMEMBER_MS - 1;
    await expect(auth.verify(`phone.${SECRET}`)).resolves.toBe('phone');
    expect(findUnique).toHaveBeenCalledTimes(1);
    now += 1;
    await expect(auth.verify(`phone.${SECRET}`)).resolves.toBe('phone');
    expect(findUnique).toHaveBeenCalledTimes(2);
    expect(REMEMBER_MS).toBe(60_000);
  });

  it('remembers the whole credential: a wrong secret neither passes nor spoils the right one', async () => {
    const auth = new DeviceAuth(fakePrisma().prisma);
    await expect(auth.verify(`phone.${OTHER}`)).resolves.toBeNull();
    await expect(auth.verify(`phone.${SECRET}`)).resolves.toBe('phone');
    await expect(auth.verify(`phone.${OTHER}`)).resolves.toBeNull();
    await expect(auth.verify(`phone.${SECRET}`)).resolves.toBe('phone');
  });

  it('keeps no more than its bound, dropping the oldest', async () => {
    const { prisma, findUnique } = fakePrisma();
    const auth = new DeviceAuth(prisma);
    for (let i = 0; i <= MAX_REMEMBERED; i++) await auth.verify(`p${i}.${SECRET}`);
    findUnique.mockClear();
    await auth.verify(`p${MAX_REMEMBERED}.${SECRET}`);
    expect(findUnique).not.toHaveBeenCalled();
    await auth.verify(`p0.${SECRET}`);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('forgets a deleted phone, also one it was looking up', async () => {
    const { prisma, findUnique } = fakePrisma();
    const auth = new DeviceAuth(prisma);
    await auth.verify(`phone.${SECRET}`);
    auth.forget('phone');
    findUnique.mockResolvedValueOnce(null);
    await expect(auth.verify(`phone.${SECRET}`)).resolves.toBeNull();

    // Deleted between the lookup and the answer: not remembered.
    const late = auth.verify(`phone.${SECRET}`);
    auth.forget('phone');
    await late;
    findUnique.mockClear();
    await auth.verify(`phone.${SECRET}`);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('notes that a phone was seen at most once an hour', async () => {
    const fresh = fakePrisma(new Date(NOW - SEEN_EVERY_MS + 1));
    await new DeviceAuth(fresh.prisma).verify(`phone.${SECRET}`);
    expect(fresh.updateMany).not.toHaveBeenCalled();

    const old = fakePrisma(new Date(NOW - SEEN_EVERY_MS));
    await new DeviceAuth(old.prisma).verify(`phone.${SECRET}`);
    expect(old.updateMany).toHaveBeenCalledWith({
      where: { id: 'phone', lastSeenAt: { lte: new Date(NOW - SEEN_EVERY_MS) } },
      data: { lastSeenAt: new Date(NOW) },
    });
    expect(SEEN_EVERY_MS).toBe(3_600_000);
  });

  it('still knows the phone when noting that fails', async () => {
    const { prisma, updateMany } = fakePrisma(new Date(0));
    updateMany.mockRejectedValueOnce(new Error('read only'));
    await expect(new DeviceAuth(prisma).verify(`phone.${SECRET}`)).resolves.toBe('phone');
  });
});
