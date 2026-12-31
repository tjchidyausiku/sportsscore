import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { FlagOutcome, MatchFlag as FlagRow } from '@ss/db';
import type { SportRegistry } from '@ss/sport-engine';
import { audit, isId, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { invalid, lockFixture } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { EVENT_NOT_FOUND, sportDefinitionOfDivision } from '../matches/common';
import { checkPeriod, EventsService } from '../matches/events.service';
import { closeFlag } from '../matches/flags';
import { MatchStateService } from '../matches/match-state.service';
import { ResultRenewalService } from '../matches/result-renewal.service';
import { clearAccountSignOffs, refreshVerification } from '../matches/verification';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import type { FlagDecisionDto, ScoringOp } from './dto';
import { isTwoTeam, SIDES, sideOf, type Claim, type Phone, type SideKey } from './seats';

const FLAG_NOT_FOUND = 'scoring.flagNotFound';
const FLAG_DECIDED = 'scoring.flagDecided';
export const NOT_TWO_TEAM = 'scoring.flagNotTwoTeam';
const SAME_PHONE = 'scoring.flagSamePhone';
const OWN_ENTRY = 'scoring.flagOwnEntry';
const OTHER_TEAM = 'scoring.flagOtherTeam';
const NEEDS_EVENT = 'scoring.flagNeedsEvent';

type FlagOp = Extract<ScoringOp, { kind: 'flag' }>;
type WithdrawOp = Extract<ScoringOp, { kind: 'withdrawFlag' }>;

/** One team disagrees with the other. Only for those who may read the scoring state. */
export interface MatchFlag {
  id: string;
  /** The scoring phone's id for it. */
  opId: string;
  /** The side that flags. It is about the other one. */
  bySide: SideKey;
  /**
   * The entry that is wrong. When one is `missing`: null, or the entry that an admin added for
   * it.
   */
  about: string | null;
  missing: { type: string; period: number; clockMs: number } | null;
  note: string | null;
  outcome: FlagOutcome;
  /** The name of whoever ended it. */
  decidedBy: string | null;
  decidedAt: Date | null;
}

/** The flags of a match, in the order in which they arrived. */
export async function readFlags(tx: TenantTx, fixtureId: string): Promise<MatchFlag[]> {
  const rows = await tx.matchFlag.findMany({
    where: { fixtureId },
    include: { decidedBy: { select: { displayName: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    opId: row.opId,
    bySide: row.bySide,
    about: row.aboutId,
    missing: missingOf(row),
    note: row.note,
    outcome: row.outcome,
    decidedBy: row.decidedBy?.displayName ?? null,
    decidedAt: row.decidedAt,
  }));
}

function missingOf(row: FlagRow): MatchFlag['missing'] {
  const { missingType: type, missingPeriod: period, missingClockMs: clockMs } = row;
  return type === null || period === null || clockMs === null ? null : { type, period, clockMs };
}

/**
 * A team says that an entry of the other one is wrong, or that something is missing. It
 * changes nothing of the match: that is for the other team, or for an admin. All methods but
 * `decide` work in the caller's transaction, which must hold the fixture's row lock.
 */
@Injectable()
export class FlagsService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly events: EventsService,
    private readonly states: MatchStateService,
    private readonly live: LivePublisher,
    private readonly renewal: ResultRenewalService,
  ) {}

  /** The side whose flag it is, also when the server refused it; null when nobody knows it. */
  async sideOf(
    tx: TenantTx,
    fixtureId: string,
    flagOpId: string,
    earlier: readonly ScoringOp[],
  ): Promise<SideKey | null> {
    const flag = await this.raisedBy(tx, fixtureId, flagOpId);
    if (flag) return flag.bySide;
    const op = earlier.find((o) => o.opId === flagOpId);
    return op?.kind === 'flag' ? op.side : null;
  }

  /** There has to be another team that records its side, on another phone. */
  checkRaise(claim: Claim, { deviceId }: Phone, { side }: FlagOp): void {
    if (!isTwoTeam(claim)) throw new ConflictException({ message: NOT_TWO_TEAM });
    const other = SIDES.find((s) => s !== side) as SideKey;
    if (claim.board.seats[other]?.deviceId === deviceId) {
      throw new ConflictException({ message: SAME_PHONE });
    }
  }

  async raise(tx: TenantTx, { ctx, match }: Phone, op: FlagOp): Promise<void> {
    const { fixtureId } = match;
    let settled: Pick<FlagRow, 'outcome' | 'decidedAt'> | null = null;
    let aboutId: string | null = null;
    if (op.about) {
      const { eventId, eventOpId } = op.about;
      const event = await tx.matchEvent.findFirst({
        where: {
          fixtureId,
          ...(eventId === undefined ? { clientId: eventOpId } : { id: eventId }),
        },
        select: { id: true, teamId: true, voidedAt: true },
      });
      if (!event) throw notFound(EVENT_NOT_FOUND);
      if (sideOf(match, event.teamId) === op.side) throw invalid(OWN_ENTRY);
      aboutId = event.id;
      if (event.voidedAt) {
        // The team has seen to it before it could hear of this.
        settled = { outcome: 'corrected', decidedAt: event.voidedAt };
      } else {
        const before = await tx.matchFlag.findMany({
          where: { aboutId, bySide: op.side, outcome: { in: ['open', 'dismissed'] } },
        });
        const open = before.find((flag) => flag.outcome === 'open');
        if (open) {
          await tx.matchFlag.update({
            where: { id: open.id },
            data: { sameOpIds: { push: op.opId } },
          });
          return;
        }
        if (before.length > 0) throw new ConflictException({ message: FLAG_DECIDED });
      }
    } else if (op.missing) {
      const { type, period } = op.missing;
      const sport = await sportDefinitionOfDivision(tx, this.registry, match.divisionId);
      if (!sport.actions.some((a) => a.key === type)) throw invalid('results.unknownAction');
      checkPeriod(sport, period);
    }
    await tx.matchFlag.create({
      data: {
        organisationId: ctx.orgId,
        fixtureId,
        opId: op.opId,
        bySide: op.side,
        aboutId,
        missingType: op.missing?.type ?? null,
        missingPeriod: op.missing?.period ?? null,
        missingClockMs: op.missing?.clockMs ?? null,
        note: op.note ?? null,
        raisedById: ctx.userId,
        ...settled,
      },
    });
    if (!settled) await this.reopen(tx, fixtureId);
    await this.states.touchState(tx, ctx, fixtureId);
  }

  /**
   * A confirmed result with an open disagreement would be a contradiction. The record is the one
   * that the referee signed, so that signature stays.
   */
  private async reopen(tx: TenantTx, fixtureId: string): Promise<void> {
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { verification: true },
    });
    if (fixture?.verification !== 'confirmed' && fixture?.verification !== 'league') return;
    await clearAccountSignOffs(tx, fixtureId);
    await refreshVerification(tx, fixtureId);
  }

  /** One that has ended in the meantime stays as it is: there is nothing to take back. */
  async withdraw(tx: TenantTx, ctx: ClubCtx, fixtureId: string, op: WithdrawOp): Promise<void> {
    const flag = await this.raisedBy(tx, fixtureId, op.flagOpId);
    if (!flag) throw notFound(FLAG_NOT_FOUND);
    if (flag.outcome !== 'open') return;
    await tx.matchFlag.update({ where: { id: flag.id }, data: closeFlag(ctx, 'withdrawn') });
    await this.states.touchState(tx, ctx, fixtureId);
  }

  /**
   * What was missing has been added by the team of `side`. Whatever `flagId` is, the action
   * counts, so this refuses nothing. Call it after the action's own writes, which raise the
   * revision.
   */
  async answer(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    flagId: string,
    side: SideKey | null,
  ): Promise<void> {
    if (!isId(flagId) || side === null) return;
    await tx.matchFlag.updateMany({
      where: { id: flagId, fixtureId, outcome: 'open', aboutId: null, bySide: { not: side } },
      data: closeFlag(ctx, 'corrected'),
    });
  }

  /** An admin settles an open flag, for good. */
  async decide(
    ctx: ClubCtx,
    fixtureId: string,
    flagId: string,
    { outcome, event }: FlagDecisionDto,
  ): Promise<MatchFlag> {
    const decided = await ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      const flag = isId(flagId)
        ? await tx.matchFlag.findFirst({
            where: { id: flagId, fixtureId },
            include: { fixture: { select: { homeTeamId: true, awayTeamId: true } } },
          })
        : null;
      if (!flag) throw notFound(FLAG_NOT_FOUND);
      if (flag.outcome !== 'open') throw new ConflictException({ message: FLAG_DECIDED });
      const adds = outcome === 'upheld' && flag.aboutId === null;
      if (adds !== (event != null)) throw invalid(NEEDS_EVENT);
      // First, so that voiding the entry settles only the other flags about it.
      await tx.matchFlag.update({ where: { id: flagId }, data: closeFlag(ctx, outcome) });
      if (event) {
        const { homeTeamId, awayTeamId } = flag.fixture;
        if (event.teamId === (flag.bySide === 'home' ? homeTeamId : awayTeamId)) {
          throw invalid(OTHER_TEAM);
        }
        const { id: aboutId } = await this.events.logEventIn(tx, ctx, fixtureId, event);
        await tx.matchFlag.update({ where: { id: flagId }, data: { aboutId } });
      } else if (outcome === 'upheld' && flag.aboutId !== null) {
        await this.events.voidEventIn(tx, ctx, fixtureId, flag.aboutId);
      } else {
        await this.states.touchState(tx, ctx, fixtureId);
      }
      // Never the note: audit data is kept.
      await audit(tx, ctx, 'flag.decide', 'MatchFlag', flagId, { fixtureId, outcome });
      const flags = await readFlags(tx, fixtureId);
      return flags.find((f) => f.id === flagId) as MatchFlag;
    });
    const renewed = await this.renewal.renew(ctx, fixtureId);
    // A flag that is dismissed changes nothing that is public.
    if (outcome === 'upheld' && !renewed) this.live.changed(ctx.orgId, fixtureId);
    return decided;
  }

  private raisedBy(tx: TenantTx, fixtureId: string, opId: string): Promise<FlagRow | null> {
    return tx.matchFlag.findFirst({
      where: { fixtureId, OR: [{ opId }, { sameOpIds: { has: opId } }] },
    });
  }
}
