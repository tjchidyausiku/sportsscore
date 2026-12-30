import { describe, expect, it } from 'vitest';
import {
  eventBehindScore,
  newsUntil,
  NOTIFICATIONS_QUEUE,
  notifyJobId,
  notifyJobOptions,
  type NotifyJob,
} from '../src/index';

const job: NotifyJob = {
  organisationId: 'o1',
  fixtureId: 'f1',
  kind: 'score',
  marker: '7',
  at: '2027-04-03T13:00:00.000Z',
};

describe('notification job', () => {
  it('has the id notify-<fixture>-<kind>-<marker>, without ":" (BullMQ forbids it)', () => {
    expect(NOTIFICATIONS_QUEUE).toBe('notifications');
    expect(notifyJobId(job)).toBe('notify-f1-score-7');
    expect(notifyJobId({ ...job, kind: 'fullTime', marker: 'once' })).toBe(
      'notify-f1-fullTime-once',
    );
  });

  it('waits 20 seconds, and its id is free once it has run', () => {
    expect(notifyJobOptions(job)).toEqual({
      jobId: 'notify-f1-score-7',
      delay: 20_000,
      removeOnComplete: true,
      removeOnFail: true,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    });
  });

  it('is news for 10 minutes, a full time for 12 hours', () => {
    const at = Date.parse(job.at);
    for (const kind of ['lineups', 'kickoff', 'score', 'periodEnd'] as const) {
      expect(newsUntil({ ...job, kind })).toBe(at + 10 * 60_000);
    }
    expect(newsUntil({ ...job, kind: 'fullTime' })).toBe(at + 12 * 3_600_000);
  });
});

describe('the event behind a score', () => {
  const at = '2027-04-03T13:00:00.000Z';

  it('is the scoring event that came last; a corrected one keeps its place', () => {
    const second = { seq: 2, data: { origin: { seq: 2, at } } };
    const corrected = { seq: 3, data: { origin: { seq: 1, at }, voidedBy: 'x' } };
    expect(eventBehindScore([second, corrected])).toEqual({
      event: second,
      origin: { seq: 2, at },
    });
    expect(eventBehindScore([])).toBeNull();
  });

  it.each([
    null,
    {},
    [],
    'x',
    { origin: null },
    { origin: { seq: '1', at } },
    { origin: { seq: 1 } },
  ])('has no time when no phone logged it (%j)', (data) => {
    expect(eventBehindScore([{ seq: 4, data }])?.origin).toEqual({ seq: 4, at: null });
  });
});
