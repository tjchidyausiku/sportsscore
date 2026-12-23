import { createTranslator } from '@ss/i18n';
import { describe, expect, it } from 'vitest';
import { fullTeamName, teamDetail, teamLabels } from '../lib/team-names';

const t = createTranslator('en');
const team = (
  id: string,
  name: string,
  gender: 'MEN' | 'WOMEN',
  ageGroup: string | null = null,
) => ({
  id,
  name,
  gender,
  ageGroup,
});

describe('team names', () => {
  it('describes a team by gender and age group, leaving out a missing age group', () => {
    expect(teamDetail(team('1', 'Dynamos', 'MEN', 'U19'), t)).toBe('Men · U19');
    expect(teamDetail(team('1', 'Dynamos', 'WOMEN'), t)).toBe('Women');
    expect(fullTeamName(team('1', 'Dynamos', 'MEN', 'U19'), t)).toBe('Dynamos (Men · U19)');
  });

  it('adds the detail only to names that more than one team in the list has', () => {
    const labels = teamLabels(
      [
        team('1', 'Dynamos', 'MEN'),
        team('2', 'Dynamos', 'MEN', 'U19'),
        team('3', 'Highlanders', 'WOMEN', 'U19'),
      ],
      t,
    );
    expect(Object.fromEntries(labels)).toEqual({
      1: 'Dynamos (Men)',
      2: 'Dynamos (Men · U19)',
      3: 'Highlanders',
    });
  });

  it('counts one team listed twice as one', () => {
    const a = team('1', 'Dynamos', 'MEN');
    expect(teamLabels([a, a], t).get('1')).toBe('Dynamos');
  });
});
