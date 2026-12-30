import { describe, expect, it } from 'vitest';
import {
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
  marker: '2-0',
  at: '2027-04-03T13:00:00.000Z',
};

describe('notification job', () => {
  it('has the id notify-<fixture>-<kind>-<marker>, without ":" (BullMQ forbids it)', () => {
    expect(NOTIFICATIONS_QUEUE).toBe('notifications');
    expect(notifyJobId(job)).toBe('notify-f1-score-2-0');
    expect(notifyJobId({ ...job, kind: 'fullTime', marker: 'once' })).toBe(
      'notify-f1-fullTime-once',
    );
  });

  it('waits 20 seconds, and its id is kept for an hour', () => {
    expect(notifyJobOptions(job)).toEqual({
      jobId: 'notify-f1-score-2-0',
      delay: 20_000,
      removeOnComplete: { age: 3600 },
      removeOnFail: true,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    });
  });

  it('keeps no id of a full time, since a match can finish again', () => {
    expect(notifyJobOptions({ ...job, kind: 'fullTime' }).removeOnComplete).toBe(true);
  });

  it('is news for 10 minutes, a full time for 12 hours', () => {
    const at = Date.parse(job.at);
    for (const kind of ['lineups', 'kickoff', 'score', 'periodEnd'] as const) {
      expect(newsUntil({ ...job, kind })).toBe(at + 10 * 60_000);
    }
    expect(newsUntil({ ...job, kind: 'fullTime' })).toBe(at + 12 * 3_600_000);
  });
});
