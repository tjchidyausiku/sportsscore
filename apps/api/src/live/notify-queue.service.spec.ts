import { Logger } from '@nestjs/common';
import type { NotifyJob } from '@ss/jobs';
import type { AppConfig } from '../config';
import { NotifyQueueService } from './notify-queue.service';

const job = (marker: string): NotifyJob => ({
  organisationId: 'o1',
  fixtureId: 'f1',
  kind: 'score',
  marker,
  at: '2027-04-03T13:00:00.000Z',
});

describe('NotifyQueueService with Redis down', () => {
  let warn: jest.SpyInstance;
  let service: NotifyQueueService;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    service = new NotifyQueueService({
      REDIS_URL: 'redis://127.0.0.1:1',
      QUEUE_PREFIX: 'ss-unit-unreachable',
    } as AppConfig);
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    warn.mockRestore();
  });

  it('returns at once, leaves no rejection, and logs what is lost', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    expect(service.announce([job('1-0'), job('2-0')])).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 1000));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      ['job notify-f1-score-1-0, notify-f1-score-2-0 not queued: Redis is not reachable'],
    ]);
  });

  it('nothing to announce is nothing to do', () => {
    service.announce([]);
    expect(warn).not.toHaveBeenCalled();
  });
});
