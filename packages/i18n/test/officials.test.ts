import { describe, expect, it } from 'vitest';
import { createTranslator, officialRole, refereeSigned } from '../src';

const t = createTranslator('en');

describe('officials in words', () => {
  it.each<[string | null | undefined, string]>([
    ['Dynamos', "Referee: T. Moyo, typed on Dynamos' phone"],
    ['CAPS', "Referee: T. Moyo, typed on CAPS' phone"],
    ['Harare City', "Referee: T. Moyo, typed on Harare City's phone"],
    [null, 'Referee: T. Moyo, typed by a league scorer'],
    [undefined, 'Referee: T. Moyo'],
  ])('who signed on the phone of %s', (team, expected) => {
    expect(refereeSigned(t, { name: 'T. Moyo', team })).toBe(expected);
  });

  it('every role has a name', () => {
    for (const role of ['REFEREE', 'ASSISTANT_1', 'ASSISTANT_2', 'FOURTH']) {
      expect(officialRole(t, role)).not.toContain('.');
    }
  });
});
