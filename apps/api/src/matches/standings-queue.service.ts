import { Inject, Injectable } from '@nestjs/common';
import { STANDINGS_QUEUE, standingsJobOptions, type StandingsJob } from '@ss/jobs';
import { CONFIG, type AppConfig } from '../config';
import { JobProducer } from '../job-producer';

/**
 * Publishes standings recomputation jobs. One that is lost is not missed for long:
 * `GET standings` re-enqueues while the table is stale.
 */
@Injectable()
export class StandingsQueueService extends JobProducer<StandingsJob> {
  constructor(@Inject(CONFIG) config: AppConfig) {
    super(config, STANDINGS_QUEUE);
  }

  /** Never throws; returns within about 1.5 seconds even when Redis is unreachable. */
  async enqueue(job: StandingsJob): Promise<void> {
    await this.add('compute', [{ data: job, opts: standingsJobOptions(job) }]);
  }
}
