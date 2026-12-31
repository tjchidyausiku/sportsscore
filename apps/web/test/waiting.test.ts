import { createTranslator } from '@ss/i18n';
import type { ScoringState } from '@ss/sdk';
import { describe, expect, it } from 'vitest';
import { waitingOf, waitsFor } from '../lib/waiting';

const t = createTranslator('en');
const teams = { home: 'Dynamos', away: 'CAPS' };
const NOTHING = { openFlags: 0, notDone: [], notSigned: [], resultProblem: null };

describe('waitsFor', () => {
  it('names what stands in the way, in the order in which it is settled', () => {
    expect(
      waitsFor(
        {
          openFlags: 2,
          notDone: ['away'],
          notSigned: ['home', 'away'],
          resultProblem: 'results.drawNotAllowed',
        },
        teams,
        t,
      ),
    ).toEqual([
      'The entries make no valid result: This sport does not allow a drawn result',
      '2 disagreements to settle',
      'CAPS has not said that everything is entered',
      'Dynamos has not signed',
      'CAPS has not signed',
    ]);
    expect(waitsFor({ ...NOTHING, openFlags: 1 }, teams, t)).toEqual(['1 disagreement to settle']);
    expect(waitsFor(NOTHING, teams, t)).toEqual([]);
  });
});

describe('waitingOf', () => {
  it('reads the same from the state of one match', () => {
    const state = {
      flags: [{ outcome: 'open' }, { outcome: 'withdrawn' }],
      seats: [
        { side: 'home', doneAt: '2027-04-03T15:00:00.000Z' },
        { side: 'away', doneAt: null },
      ],
      signOffs: [{ role: 'AWAY_TEAM' }],
      resultProblem: null,
    } as unknown as ScoringState;
    expect(waitingOf(state)).toEqual({
      openFlags: 1,
      notDone: ['away'],
      notSigned: ['home'],
      resultProblem: null,
    });
  });
});
