import { PrismaClient } from '@prisma/client';

/** Idempotent seed: safe to run any number of times. */
const prisma = new PrismaClient();

const ZW = {
  code: 'ZW',
  name: 'Zimbabwe',
  currencies: ['USD', 'ZWG'],
  defaultCurrency: 'USD',
  locales: ['en', 'sn', 'nd'],
  timezone: 'Africa/Harare',
  phonePrefix: '+263',
  featureFlags: { paidFantasy: false },
};

async function main(): Promise<void> {
  const { code, ...rest } = ZW;
  await prisma.country.upsert({ where: { code }, create: ZW, update: rest });
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
