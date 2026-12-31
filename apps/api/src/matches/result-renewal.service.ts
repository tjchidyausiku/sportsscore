import { Injectable, Logger } from '@nestjs/common';
import { prismaCode, type ClubCtx } from '../club/common';
import { LivePublisher } from '../live/live-publisher.service';
import { NotifyQueueService } from '../live/notify-queue.service';
import { isStale } from './match-state.service';
import { enqueueBumped } from './results-version';
import { ResultsService } from './results.service';
import { StandingsQueueService } from './standings-queue.service';

/** Makes the result of a match of two teams follow the entries that arrive after its end. */
@Injectable()
export class ResultRenewalService {
  private readonly log = new Logger(ResultRenewalService.name);

  constructor(
    private readonly results: ResultsService,
    private readonly queue: StandingsQueueService,
    private readonly live: LivePublisher,
    private readonly notify: NotifyQueueService,
  ) {}

  /**
   * Makes the result again if it is stale, in a transaction of its own. Call it after the
   * commit of whatever may have changed the entries, and before somebody relies on the result.
   * It never throws: what was recorded stands, and the next call tries again. True when it
   * changed the match; watchers have then been told.
   */
  async renew(ctx: ClubCtx, fixtureId: string): Promise<boolean> {
    try {
      if (!(await isStale(ctx.db, fixtureId))) return false;
      const renewed = await ctx.db.$transaction((tx) => this.results.renewIn(tx, ctx, fixtureId));
      if (!renewed) return false;
      this.live.changed(ctx.orgId, fixtureId);
      this.notify.announce(renewed.news);
      await enqueueBumped(this.queue, ctx.orgId, renewed.bumped);
      return true;
    } catch (err) {
      // Never the message: it may quote what was written.
      const why = prismaCode(err) ?? (err instanceof Error ? err.name : 'unknown');
      this.log.warn(`the result of match ${fixtureId} was not made again: ${why}`);
      return false;
    }
  }
}
