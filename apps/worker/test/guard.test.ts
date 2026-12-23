import { describe, expect, it } from 'vitest';
import { assertWorkerTestEnv } from './guard';

const DEV = 'postgresql://u:p@localhost:5433/sportsscore';
const TEST = 'postgresql://u:p@localhost:5433/sportsscore_test';

describe('worker test database guard', () => {
  it('accepts the test database', () => {
    expect(assertWorkerTestEnv({ DATABASE_URL_TEST: TEST, DATABASE_URL: TEST }, DEV)).toBe(
      'sportsscore_test',
    );
  });

  it('refuses a database that is not a test database', () => {
    expect(() =>
      assertWorkerTestEnv({ DATABASE_URL_TEST: DEV, DATABASE_URL: DEV }, undefined),
    ).toThrow(/test database/);
    expect(() =>
      assertWorkerTestEnv(
        { DATABASE_URL_TEST: 'postgresql://u:p@localhost:5433/production', DATABASE_URL: TEST },
        DEV,
      ),
    ).toThrow(/test database/);
  });

  it('refuses a test URL that equals the dev URL', () => {
    expect(() =>
      assertWorkerTestEnv({ DATABASE_URL_TEST: TEST, DATABASE_URL: TEST }, TEST),
    ).toThrow(/equals DATABASE_URL/);
  });

  it('refuses when DATABASE_URL_TEST is missing', () => {
    expect(() => assertWorkerTestEnv({ DATABASE_URL: TEST }, DEV)).toThrow(/DATABASE_URL_TEST/);
  });

  it('refuses when the Prisma client would point somewhere else', () => {
    expect(() => assertWorkerTestEnv({ DATABASE_URL_TEST: TEST, DATABASE_URL: DEV }, DEV)).toThrow(
      /DATABASE_URL must equal/,
    );
  });
});
