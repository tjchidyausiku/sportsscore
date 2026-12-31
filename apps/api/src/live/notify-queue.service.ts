import { Inject, Injectable } from '@nestjs/common';
import { NOTIFICATIONS_QUEUE, notifyJobOptions, type NotifyJob } from '@ss/jobs';
import { CONFIG, type AppConfig } from '../config';
import { JobProducer } from '../job-producer';

/**
 * Tells the worker what happened in a match, for the phones that follow it. Only live
 * scoring does this: a result typed in on the web announces nothing.
 */
@Injectable()
export class NotifyQueueService extends JobProducer<NotifyJob> {
  constructor(@Inject(CONFIG) config: AppConfig) {
    super(config, NOTIFICATIONS_QUEUE);
  }

  /**
   * Call it after the commit. It returns at once and never throws: scoring does not wait
   * for Redis. What Redis does not take is not announced.
   */
  announce(jobs: readonly NotifyJob[]): void {
    if (jobs.length === 0) return;
    void this.add(
      'notify',
      jobs.map((data) => ({ data, opts: notifyJobOptions(data) })),
    );
  }
}
