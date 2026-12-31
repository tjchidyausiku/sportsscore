import { createTranslator } from '@ss/i18n';
import type { ScoringState } from '@ss/sdk';
import { describe, expect, it } from 'vitest';
import { waitingOf, waitsFor } from '../lib/waiting';

const t = createTranslator('en');
const teams = { home: 'Dynamos', away: 'CAPS' };
const NOTHING = {
  openFlags: 0,
  refereeMissing: false,
  notDone: [],
  notSigned: [],
  resultProblem: null,
};

describe('waitsFor', () => {
  it('names what stands in the way, in the order in which it is settled', () => {
    expect(
      waitsFor(
        {
          openFlags: 2,
          refereeMissing: true,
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
      'The referee has not signed',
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
      twoTeam: true,
      refereeMustSign: true,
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
      refereeMissing: true,
      notDone: ['away'],
      notSigned: ['home'],
      resultProblem: null,
    });
    const signed = { ...state, signOffs: [{ role: 'REFEREE' }] } as unknown as ScoringState;
    expect(waitingOf(signed)).toMatchObject({ refereeMissing: false });
    expect(waitingOf({ ...state, refereeMustSign: false })).toMatchObject({
      refereeMissing: false,
    });
  });

  it('a match on one phone waits for the referee alone', () => {
    const state = {
      ...{ twoTeam: false, refereeMustSign: true, resultProblem: null },
      ...{ flags: [], seats: [], signOffs: [] },
    } as unknown as ScoringState;
    expect(waitingOf(state)).toEqual({ ...NOTHING, refereeMissing: true });
  });
});
