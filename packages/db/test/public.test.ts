import { FixtureStatus, Verification } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { publicVerification } from '../src';

describe('publicVerification', () => {
  const shown = { provisional: 'provisional', confirmed: 'confirmed', league: 'confirmed' };

  it('has a word only for a finished match whose result somebody has to confirm', () => {
    for (const status of Object.values(FixtureStatus)) {
      for (const verification of [...Object.values(Verification), null]) {
        const word = (shown as Record<string, string>)[verification ?? ''] ?? null;
        expect([status, verification, publicVerification({ status, verification })]).toEqual([
          status,
          verification,
          status === 'COMPLETED' ? word : null,
        ]);
      }
    }
  });

  it('has none for a value that a newer version stored', () => {
    const verification = 'appealed' as Verification;
    expect(publicVerification({ status: 'COMPLETED', verification })).toBeNull();
  });
});
