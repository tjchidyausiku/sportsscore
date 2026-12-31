import { describe, expect, it } from 'vitest';
import { formatMatchCode, parseMatchCode } from '../src';

describe('parseMatchCode', () => {
  it.each(['ABCD2345', 'ABCD-2345', 'abcd-2345', ' ab cd 23 45 ', 'ABCD–2345', 'A-B-C-D-2-3-4-5'])(
    'reads %j',
    (typed) => expect(parseMatchCode(typed)).toBe('ABCD2345'),
  );

  it.each([
    '',
    'ABCD234',
    'ABCD23456',
    // Not in the alphabet, as they look like others.
    'ABCD234I',
    'ABCD234O',
    'ABCD2340',
    'ABCD2341',
    'ABCDL345',
    // Letters that only become A to Z when written in capitals.
    'ABCD23ß',
    'ABCD234ſ',
    'ABCD/2345',
    '../ABCD2345',
    'ABCD2345\u0000',
  ])('refuses %j', (typed) => expect(parseMatchCode(typed)).toBeNull());
});

it('shows a code in two halves', () => {
  expect(formatMatchCode('ABCD2345')).toBe('ABCD-2345');
  expect(parseMatchCode(formatMatchCode('ABCD2345'))).toBe('ABCD2345');
});
