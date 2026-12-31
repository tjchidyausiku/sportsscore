import { Injectable } from '@nestjs/common';
import type { ClubCtx } from '../club/common';
import { readFixtureViews } from '../competitions/fixtures.service';
import { PackService, type ScoringFixture } from './pack.service';
import { SIDES, type SideKey } from './seats';
import { TEAM_ROLE } from './signing.service';

/** A match whose result is not confirmed, and what stands in the way. */
export interface WaitingMatch extends ScoringFixture {
  /** Disagreements that nobody has settled. */
  openFlags: number;
  /** The sides that have not said that they entered everything. */
  notDone: SideKey[];
  notSigned: SideKey[];
  /** Why the entries make no valid result: an i18n key. */
  resultProblem: string | null;
}

export interface WaitingMatches {
  items: WaitingMatch[];
  /** There are more than these. */
  more: boolean;
}

const MAX = 100;

@Injectable()
export class WaitingService {
  constructor(private readonly packs: PackService) {}

  /** The provisional matches, by kickoff, the oldest first. */
  async list(ctx: ClubCtx): Promise<WaitingMatches> {
    const found = await ctx.db.fixture.findMany({
      where: { verification: 'provisional' },
      select: { id: true },
      orderBy: [{ kickoffAt: 'asc' }, { id: 'asc' }],
      take: MAX + 1,
    });
    const ids = found.slice(0, MAX).map((f) => f.id);
    const inThese = { fixtureId: { in: ids } };
    const views = await readFixtureViews(ctx.db, { id: { in: ids } });
    const fixtures = await this.packs.withNames(ctx.db, views);
    const flags = await ctx.db.matchFlag.findMany({
      where: { ...inThese, outcome: 'open' },
      select: { fixtureId: true },
    });
    const seats = await ctx.db.matchSeat.findMany({
      where: { ...inThese, doneAt: { not: null } },
      select: { fixtureId: true, side: true },
    });
    const signOffs = await ctx.db.matchSignOff.findMany({
      where: { ...inThese, method: 'account' },
      select: { fixtureId: true, role: true },
    });
    const states = await ctx.db.matchState.findMany({
      where: inThese,
      select: { fixtureId: true, resultProblem: true },
    });
    const items = fixtures.map((fixture): WaitingMatch => {
      const ofThis = (row: { fixtureId: string }) => row.fixtureId === fixture.id;
      const done = seats.filter(ofThis).map((seat) => seat.side);
      const signed = signOffs.filter(ofThis).map((signOff) => signOff.role);
      return {
        ...fixture,
        openFlags: flags.filter(ofThis).length,
        notDone: SIDES.filter((side) => !done.includes(side)),
        notSigned: SIDES.filter((side) => !signed.includes(TEAM_ROLE[side])),
        resultProblem: states.find(ofThis)?.resultProblem ?? null,
      };
    });
    return { items, more: found.length > MAX };
  }
}
