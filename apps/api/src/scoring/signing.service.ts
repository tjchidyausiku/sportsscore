import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma, SignOffRole } from '@ss/db';
import { audit, type ClubCtx, type TenantTx } from '../club/common';
import { lockFixture } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { MatchStateService } from '../matches/match-state.service';
import { ResultRenewalService } from '../matches/result-renewal.service';
import { FINISHED, refreshVerification } from '../matches/verification';
import { FORBIDDEN } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import type { ConfirmDto, SignDto } from './dto';
import { NOT_TWO_TEAM } from './flags.service';
import { PackService, type ScoringState } from './pack.service';
import { openMatch, rightsOf, scorerName, SIDES, TEAM_FORBIDDEN, type SideKey } from './seats';

const RESULT_ENTERED = 'scoring.resultEntered';
const NOT_FINISHED = 'scoring.notFinished';
const RECORD_CHANGED = 'scoring.recordChanged';
const FLAGS_OPEN = 'scoring.flagsOpen';
const NOT_DONE = 'scoring.notDone';
const SAME_SIGNER = 'scoring.sameSigner';

/** The sign-off of a team, by the account of somebody linked to it. */
export const TEAM_ROLE: Record<SideKey, SignOffRole> = { home: 'HOME_TEAM', away: 'AWAY_TEAM' };

const conflict = (message: string) => new ConflictException({ message });

/**
 * Both teams sign the record as the server has it, or an admin confirms it in their place.
 * What changes the match holds the fixture's lock and removes the signatures. So one that is
 * given under that lock, for the hash that the person saw, never stands on anything else.
 */
@Injectable()
export class SigningService {
  constructor(
    private readonly packs: PackService,
    private readonly states: MatchStateService,
    private readonly renewal: ResultRenewalService,
    private readonly live: LivePublisher,
  ) {}

  sign(
    ctx: ClubCtx,
    fixtureId: string,
    { side, recordHash }: Pick<SignDto, 'side' | 'recordHash'>,
  ): Promise<ScoringState> {
    return this.change(ctx, fixtureId, async (tx, match) => {
      const { linked } = await rightsOf(tx, ctx.userId, match);
      if (!linked.has(side)) throw new ForbiddenException({ message: TEAM_FORBIDDEN });
      const state = await this.packs.readState(tx, fixtureId);
      this.checkRecord(state, recordHash);
      const signedBy = (of: SideKey) => state.signOffs.find((s) => s.role === TEAM_ROLE[of]);
      // Again after a lost answer, or a colleague was first.
      if (signedBy(side)) return false;
      this.checkFlags(state);
      if (SIDES.some((s) => !state.seats.some((seat) => seat.side === s && seat.doneAt))) {
        throw conflict(NOT_DONE);
      }
      const other = side === 'home' ? 'away' : 'home';
      if (signedBy(other)?.userId === ctx.userId) throw conflict(SAME_SIGNER);
      await this.write(tx, ctx, fixtureId, {
        role: TEAM_ROLE[side],
        method: 'account',
        recordHash,
      });
      await audit(tx, ctx, 'match.sign', 'Fixture', fixtureId, { side });
      return true;
    });
  }

  confirm(
    ctx: ClubCtx,
    fixtureId: string,
    { reason, recordHash }: Pick<ConfirmDto, 'reason' | 'recordHash'>,
  ): Promise<ScoringState> {
    return this.change(ctx, fixtureId, async (tx) => {
      const admin = await tx.membership.count({
        where: { userId: ctx.userId, role: { in: [...ADMIN_ROLES] } },
      });
      if (admin === 0) throw new ForbiddenException(FORBIDDEN);
      const state = await this.packs.readState(tx, fixtureId);
      if (state.verification === 'confirmed') throw conflict(FINISHED);
      this.checkRecord(state, recordHash);
      this.checkFlags(state);
      await this.write(tx, ctx, fixtureId, {
        role: 'LEAGUE',
        method: 'league',
        recordHash,
        reason,
      });
      // Never the reason: audit data is kept.
      await audit(tx, ctx, 'match.confirm', 'Fixture', fixtureId, { outcome: 'league' });
      return true;
    });
  }

  /** `work` under the fixture's lock. It says whether it changed anything. */
  private async change(
    ctx: ClubCtx,
    fixtureId: string,
    work: (tx: TenantTx, match: Awaited<ReturnType<typeof openMatch>>['match']) => Promise<boolean>,
  ): Promise<ScoringState> {
    const { match } = await openMatch(ctx.db, ctx.userId, fixtureId);
    await this.renewal.renew(ctx, fixtureId);
    const { changed, state } = await ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      const changed = await work(tx, match);
      return { changed, state: await this.packs.readState(tx, fixtureId) };
    });
    if (changed) this.live.changed(ctx.orgId, fixtureId);
    return state;
  }

  /** The match has a record that can be signed, and it is the one that the person saw. */
  private checkRecord(state: ScoringState, recordHash: string): void {
    if (state.verification === 'league') throw conflict(FINISHED);
    if (state.resultSource === 'MANUAL') throw conflict(RESULT_ENTERED);
    if (state.status !== 'COMPLETED') throw conflict(NOT_FINISHED);
    if (!state.twoTeam) throw conflict(NOT_TWO_TEAM);
    if (state.recordHash !== recordHash) throw conflict(RECORD_CHANGED);
  }

  private checkFlags(state: ScoringState): void {
    if (state.flags.some((flag) => flag.outcome === 'open')) throw conflict(FLAGS_OPEN);
  }

  private async write(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    signOff: Pick<
      Prisma.MatchSignOffUncheckedCreateInput,
      'role' | 'method' | 'recordHash' | 'reason'
    >,
  ): Promise<void> {
    await tx.matchSignOff.create({
      data: {
        ...signOff,
        organisationId: ctx.orgId,
        fixtureId,
        userId: ctx.userId,
        name: await scorerName(tx, ctx.userId),
        signedAt: new Date(),
      },
    });
    await this.states.touchState(tx, ctx, fixtureId);
    await refreshVerification(tx, fixtureId);
  }
}
