import { describe, expect, it } from 'vitest';
import { isStandIn } from '../src';

describe('isStandIn', () => {
  it.each<[string, string | null, boolean]>([
    ['T Moyo', 'T Moyo', false],
    [' t  MOYO ', 'T Moyo', false],
    ['T Moyo', 'T   Moyo', false],
    ['Zoe\u0308', 'Zo\u00eb', false],
    ['S Dube', 'T Moyo', true],
    ['T. Moyo', 'T Moyo', true],
    ['TMoyo', 'T Moyo', true],
    ['S Dube', null, false],
  ])('%s, with %s appointed: %s', (name, appointedName, expected) => {
    expect(isStandIn({ name, appointedName })).toBe(expected);
  });
});
