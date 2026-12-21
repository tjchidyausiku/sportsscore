import { describe, expect, it } from 'vitest';
import { assertSafeTestDatabaseUrl } from '../src/test-guard';

const DEV = 'postgresql://u:p@localhost:5433/sportsscore';

describe('assertSafeTestDatabaseUrl', () => {
  it('accepts a database whose name has a `test` word and returns the name', () => {
    for (const name of ['sportsscore_test', 'test', 'test_sportsscore', 'ss_test_2']) {
      expect(assertSafeTestDatabaseUrl(`postgresql://u:p@localhost:5433/${name}`, DEV)).toBe(name);
    }
  });

  it('works without a dev URL', () => {
    expect(assertSafeTestDatabaseUrl('postgresql://u:p@localhost:5433/x_test')).toBe('x_test');
  });

  it('rejects a missing or unparseable URL', () => {
    expect(() => assertSafeTestDatabaseUrl(undefined)).toThrow(/DATABASE_URL_TEST must be set/);
    expect(() => assertSafeTestDatabaseUrl('')).toThrow(/DATABASE_URL_TEST must be set/);
    expect(() => assertSafeTestDatabaseUrl('not a url')).toThrow(/not a valid URL/);
  });

  it('rejects names that merely contain "test" inside a word', () => {
    for (const name of ['contest', 'sportsscore', 'latest', 'testing', 'attestation', 'tests']) {
      expect(() => assertSafeTestDatabaseUrl(`postgresql://u:p@localhost:5433/${name}`)).toThrow(
        /must name a test database/,
      );
    }
  });

  it('rejects the dev database, however the URL is spelled', () => {
    const same = 'postgresql://u:p@localhost:5433/sportsscore_test';
    expect(() => assertSafeTestDatabaseUrl(same, same)).toThrow(/equals DATABASE_URL/);
    expect(() =>
      assertSafeTestDatabaseUrl(same, 'postgresql://other:pw@LOCALHOST:5433/sportsscore_test?x=1'),
    ).toThrow(/equals DATABASE_URL/);
  });

  it('allows the same name on a different server', () => {
    expect(
      assertSafeTestDatabaseUrl(
        'postgresql://u:p@localhost:5433/sportsscore_test',
        'postgresql://u:p@db.internal:5432/sportsscore_test',
      ),
    ).toBe('sportsscore_test');
  });
});
