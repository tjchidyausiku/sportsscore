import { describe, expect, it } from 'vitest';
import { equationProblem } from '../lib/equations';
import { acceptsResult, statusActions } from '../lib/fixture-controls';
import { refreshStep } from '../lib/stale';

describe('statusActions', () => {
  const moves = (status: Parameters<typeof statusActions>[0]) =>
    statusActions(status).map((a) => a.to);

  it('offers only the moves the API allows from each status', () => {
    expect(moves('SCHEDULED')).toEqual(['POSTPONED', 'CANCELLED', 'ABANDONED']);
    expect(moves('POSTPONED')).toEqual(['SCHEDULED', 'CANCELLED']);
    expect(moves('CANCELLED')).toEqual(['SCHEDULED']);
    expect(moves('LIVE')).toEqual(['ABANDONED']);
  });

  it('offers none from a completed or abandoned fixture', () => {
    expect(moves('COMPLETED')).toEqual([]);
    expect(moves('ABANDONED')).toEqual([]);
  });

  it('names each move by an i18n key', () => {
    expect(statusActions('POSTPONED').map((a) => a.labelKey)).toEqual([
      'fixtures.action.reinstate',
      'fixtures.action.cancel',
    ]);
  });
});

describe('acceptsResult', () => {
  it('refuses a result on postponed and cancelled fixtures only', () => {
    expect(acceptsResult('POSTPONED')).toBe(false);
    expect(acceptsResult('CANCELLED')).toBe(false);
    for (const s of ['SCHEDULED', 'LIVE', 'COMPLETED', 'ABANDONED'] as const) {
      expect(acceptsResult(s)).toBe(true);
    }
  });
});

describe('equationProblem', () => {
  it('reads the column and 0-based position of an equation error', () => {
    expect(equationProblem({ column: 'PTS', position: 6, code: 'unknownVariable' })).toEqual({
      column: 'PTS',
      position: 6,
    });
  });

  it('is null for anything else, whatever its shape', () => {
    for (const details of [
      undefined,
      null,
      'x',
      42,
      ['must be a string'],
      {},
      { column: 'PTS' },
      { column: 7, position: 1 },
      { column: 'PTS', position: -1 },
      { column: 'PTS', position: 1.5 },
      { column: 'PTS', position: '3' },
    ]) {
      expect(equationProblem(details), JSON.stringify(details)).toBeNull();
    }
  });
});

describe('refreshStep', () => {
  it('refreshes every couple of seconds, then gives up after 30 s', () => {
    expect(refreshStep(0)).toBe('refresh');
    expect(refreshStep(29_999)).toBe('refresh');
    expect(refreshStep(30_000)).toBe('giveUp');
    expect(refreshStep(60_000)).toBe('giveUp');
  });
});
