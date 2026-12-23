import { describe, expect, it } from 'vitest';
import { STANDINGS_QUEUE, standingsJobId } from '../src/index';

describe('standings job', () => {
  it('names the queue', () => {
    expect(STANDINGS_QUEUE).toBe('standings');
  });

  it('builds a job id without ":" (BullMQ forbids it in custom ids)', () => {
    const id = standingsJobId({ organisationId: 'o1', divisionId: 'd1', version: 7 });
    expect(id).toBe('standings-d1-7');
    expect(id).not.toContain(':');
  });

  it('differs per version and per division', () => {
    const a = standingsJobId({ organisationId: 'o', divisionId: 'd1', version: 1 });
    expect(a).not.toBe(standingsJobId({ organisationId: 'o', divisionId: 'd1', version: 2 }));
    expect(a).not.toBe(standingsJobId({ organisationId: 'o', divisionId: 'd2', version: 1 }));
  });
});
