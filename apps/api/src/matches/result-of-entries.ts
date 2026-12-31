import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@ss/db';
import {
  MatchError,
  reduceMatch,
  type LineupInput,
  type SideResult,
  type SportDefinition,
} from '@ss/sport-engine';
import type { TenantTx } from '../club/common';
import { invalid } from '../competitions/common';
import { toEventInput } from './common';
import { MAX_SIDE_VALUE } from './dto';

/** The ways a result can be wrong, as the API's error keys. */
export const INVALID = 'results.invalid';
const DRAW = 'results.drawNotAllowed';

export type Sides = { home: SideResult; away: SideResult };

/** Range and draw rules shared by manual entry and from-events. */
export function checkSides(def: SportDefinition, sides: Sides): Sides {
  for (const side of [sides.home, sides.away]) {
    if (Object.values(side).some((n) => !Number.isInteger(n) || n < 0 || n > MAX_SIDE_VALUE)) {
      throw invalid(INVALID);
    }
  }
  if (!def.allowsDraw && sides.home.score === sides.away.score) throw invalid(DRAW);
  return sides;
}

/** What the entries of a match come to. */
export interface EntriesResult {
  sides: Sides;
  /** How many events counted. */
  events: number;
  stats: Omit<Prisma.PlayerMatchStatCreateManyInput, 'organisationId'>[];
}

/** Reduces the lineups and the events that count. Only reads; 400 when they make no result. */
export async function resultOfEntries(
  tx: TenantTx,
  sport: SportDefinition,
  { id: fixtureId, homeTeamId, awayTeamId }: { id: string; homeTeamId: string; awayTeamId: string },
): Promise<EntriesResult> {
  const state = await tx.matchState.findUnique({
    where: { fixtureId },
    select: { period: true },
  });
  const [lineupRows, eventRows] = await Promise.all([
    tx.lineupEntry.findMany({ where: { fixtureId } }),
    tx.matchEvent.findMany({ where: { fixtureId, voidedAt: null }, orderBy: { seq: 'asc' } }),
  ]);
  const lineups: { home: LineupInput[]; away: LineupInput[] } = { home: [], away: [] };
  for (const r of lineupRows) {
    lineups[r.teamId === homeTeamId ? 'home' : 'away'].push({
      playerId: r.playerId,
      starter: r.starter,
      ...(r.position === null ? {} : { position: r.position }),
    });
  }
  let summary: ReturnType<typeof reduceMatch>;
  try {
    summary = reduceMatch(sport, {
      lineups,
      events: eventRows.map((e) => toEventInput(e, homeTeamId)),
      ...(state && state.period > 0 ? { periodsPlayed: state.period } : {}),
    });
  } catch (err) {
    if (err instanceof MatchError) throw new BadRequestException({ message: err.key });
    throw err;
  }
  return {
    sides: checkSides(sport, { home: summary.home, away: summary.away }),
    events: eventRows.length,
    stats: summary.players.map((p) => ({
      fixtureId,
      playerId: p.playerId,
      teamId: p.side === 'home' ? homeTeamId : awayTeamId,
      position: p.position ?? null,
      minutesPlayed: p.minutesPlayed,
      stats: { ...p.stats },
    })),
  };
}
