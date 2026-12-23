import { Inject, Injectable } from '@nestjs/common';
import { liveScore, type SportRegistry } from '@ss/sport-engine';
import { notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, sportOfDivision } from '../competitions/common';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { toEventInput } from './common';

@Injectable()
export class MatchStateService {
  constructor(@Inject(SPORT_REGISTRY) private readonly registry: SportRegistry) {}

  /**
   * Recalculates the live score from the events, raises the match's revision and
   * returns it; the first call creates the row. Call it after the writes, in their
   * transaction, while it holds the fixture's row lock.
   */
  async touchState(tx: TenantTx, ctx: ClubCtx, fixtureId: string): Promise<number> {
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { divisionId: true, homeTeamId: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    const key = await sportOfDivision(tx, fixture.divisionId);
    // A sport that is no longer registered has no score, but its fixtures can still be moved.
    const sport = this.registry.list().find((s) => s.key === key);
    const events = await tx.matchEvent.findMany({ where: { fixtureId, voidedAt: null } });
    const score = sport
      ? liveScore(
          sport,
          events.map((e) => toEventInput(e, fixture.homeTeamId)),
        )
      : { home: 0, away: 0 };
    const data = { homeScore: score.home, awayScore: score.away };
    const { revision } = await tx.matchState.upsert({
      where: { fixtureId },
      create: { organisationId: ctx.orgId, fixtureId, ...data, revision: 1 },
      update: { ...data, revision: { increment: 1 } },
      select: { revision: true },
    });
    return revision;
  }
}

/** A sign-off agrees to the match as it was, so whatever changes the match removes them. */
export async function clearSignOffs(tx: TenantTx, fixtureId: string): Promise<void> {
  await tx.matchSignOff.deleteMany({ where: { fixtureId } });
}
