import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma, SignOffRole } from '@ss/db';
import { audit, type ClubCtx, type TenantTx } from '../club/common';
import { lockFixture } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { MatchStateService } from '../matches/match-state.service';
import { ResultRenewalService } from '../matches/result-renewal.service';
import {
  clearAccountSignOffs,
  FINISHED,
  publicVerificationOf,
  refreshVerification,
} from '../matches/verification';
import { appointedReferee } from '../officials/appointments.service';
import { FORBIDDEN } from '../orgs/org-access.guard';
import { ADMIN_ROLES } from '../orgs/role-grants';
import type { ConfirmDto, RefereeSignDto, SignDto } from './dto';
import { NOT_TWO_TEAM } from './flags.service';
import { PackService, type ScoringState } from './pack.service';
import {
  openMatch,
  rightsOf,
  scorerName,
  SIDES,
  TEAM_FORBIDDEN,
  teamSidesOf,
  type SeatMatch,
  type SideKey,
} from './seats';

const RESULT_ENTERED = 'scoring.resultEntered';
const NOT_FINISHED = 'scoring.notFinished';
const RECORD_CHANGED = 'scoring.recordChanged';
const FINISH_AGAIN = 'scoring.finishAgain';
const FLAGS_OPEN = 'scoring.flagsOpen';
const NOT_DONE = 'scoring.notDone';
const REFEREE_FIRST = 'scoring.refereeFirst';
const SAME_SIGNER = 'scoring.sameSigner';

/** The sign-off of a team, by the account of somebody linked to it. */
export const TEAM_ROLE: Record<SideKey, SignOffRole> = { home: 'HOME_TEAM', away: 'AWAY_TEAM' };

const conflict = (message: string) => new ConflictException({ message });

/**
 * Both teams sign the record as the server has it, or an admin confirms it in their place. A
 * referee signs before them, and is then part of what they sign.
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
      if (state.verification === 'league') throw conflict(FINISHED);
      this.checkResult(state);
      this.checkHash(state, recordHash);
      const signedBy = (of: SideKey) => state.signOffs.find((s) => s.role === TEAM_ROLE[of]);
      // Again after a lost answer, or a colleague was first.
      if (signedBy(side)) return;
      this.checkSettled(state);
      if (state.refereeMustSign && !state.signOffs.some((s) => s.role === 'REFEREE')) {
        throw conflict(REFEREE_FIRST);
      }
      const other = side === 'home' ? 'away' : 'home';
      if (signedBy(other)?.userId === ctx.userId) throw conflict(SAME_SIGNER);
      await this.write(tx, ctx, fixtureId, {
        role: TEAM_ROLE[side],
        method: 'account',
        recordHash,
      });
      await audit(tx, ctx, 'match.sign', 'Fixture', fixtureId, { side });
    });
  }

  /**
   * The referee has no account, so the name is typed on the phone of somebody who records the
   * match. Whoever that was goes into the record, for the other team to see before it signs.
   */
  refereeSign(
    ctx: ClubCtx,
    fixtureId: string,
    { name, recordHash }: Pick<RefereeSignDto, 'name' | 'recordHash'>,
  ): Promise<ScoringState> {
    return this.change(ctx, fixtureId, async (tx, match) => {
      const { deviceId, side, all } = await this.typist(tx, ctx, match);
      const state = await this.packs.readState(tx, fixtureId);
      if (state.verification === 'league' && !all) throw conflict(FINISHED);
      this.checkResult(state);
      const before = await tx.matchSignOff.findUnique({
        where: { fixtureId_role: { fixtureId, role: 'REFEREE' } },
      });
      // Again after a lost answer. By now the record has another hash, as the referee is in it.
      const isSame =
        before?.name === name && before.userId === ctx.userId && before.recordHash === recordHash;
      if (isSame) return;
      this.checkHash(state, recordHash);
      this.checkSettled(state);
      await tx.matchSignOff.deleteMany({ where: { fixtureId, role: 'REFEREE' } });
      // They signed a record with another referee, or with none.
      await clearAccountSignOffs(tx, fixtureId);
      await this.write(tx, ctx, fixtureId, {
        ...{ role: 'REFEREE', method: 'typed', name, recordHash, deviceId, side },
        appointedName: await appointedReferee(tx, fixtureId),
      });
      await audit(tx, ctx, 'match.refereeSign', 'Fixture', fixtureId, { side });
    });
  }

  /**
   * Who types the referee's name: somebody with a seat, an admin or a neutral scorer. `side` is
   * the team that they are linked to, whichever side they record: whoever stands in for the
   * other team does so on a phone of their own. Null for those without a team.
   */
  private async typist(
    tx: TenantTx,
    { userId }: ClubCtx,
    match: SeatMatch,
  ): Promise<{ deviceId: string | null; side: SideKey | null; all: boolean }> {
    const rights = await rightsOf(tx, userId, match);
    const seats = await tx.matchSeat.findMany({
      where: { fixtureId: match.fixtureId, userId },
      orderBy: { side: 'asc' },
    });
    const own = teamSidesOf(rights);
    if (!rights.all && (own.length === 0 || seats.length === 0)) {
      throw new ForbiddenException({ message: TEAM_FORBIDDEN });
    }
    const seat = seats.find((s) => own.includes(s.side)) ?? seats[0];
    const side = own.find((s) => s === seat?.side) ?? own[0] ?? null;
    return { deviceId: seat?.deviceId ?? null, side, all: rights.all };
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
      if (state.verification === 'confirmed' || state.verification === 'league') {
        throw conflict(FINISHED);
      }
      // One phone recorded it, and the referee who must sign has not.
      const waits = !state.twoTeam && state.verification === 'provisional';
      this.checkResult(state, waits);
      // An entry came after the result. Unlike that of two teams, it does not follow by itself.
      if (waits && state.resultStale) throw conflict(FINISH_AGAIN);
      this.checkHash(state, recordHash);
      this.checkFlags(state);
      await this.write(tx, ctx, fixtureId, {
        role: 'LEAGUE',
        method: 'league',
        recordHash,
        reason,
      });
      // Never the reason: audit data is kept.
      await audit(tx, ctx, 'match.confirm', 'Fixture', fixtureId, { outcome: 'league' });
    });
  }

  /** `work` under the fixture's lock. */
  private async change(
    ctx: ClubCtx,
    fixtureId: string,
    work: (tx: TenantTx, match: Awaited<ReturnType<typeof openMatch>>['match']) => Promise<void>,
  ): Promise<ScoringState> {
    const { match } = await openMatch(ctx.db, ctx.userId, fixtureId);
    await this.renewal.renew(ctx, fixtureId);
    const { changed, state } = await ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      const before = await publicVerificationOf(tx, fixtureId);
      await work(tx, match);
      const changed = (await publicVerificationOf(tx, fixtureId)) !== before;
      return { changed, state: await this.packs.readState(tx, fixtureId) };
    });
    // Who has signed is not public, so a signature alone is nothing to tell.
    if (changed) this.live.changed(ctx.orgId, fixtureId);
    return state;
  }

  /** The match has a result that can be agreed to. `onePhone`: also without two teams. */
  private checkResult(state: ScoringState, onePhone = false): void {
    if (state.resultSource === 'MANUAL') throw conflict(RESULT_ENTERED);
    if (state.status !== 'COMPLETED') throw conflict(NOT_FINISHED);
    if (!state.twoTeam && !onePhone) throw conflict(NOT_TWO_TEAM);
  }

  /** The record is the one that the person saw. */
  private checkHash(state: ScoringState, recordHash: string): void {
    if (state.recordHash !== recordHash) throw conflict(RECORD_CHANGED);
  }

  private checkFlags(state: ScoringState): void {
    if (state.flags.some((flag) => flag.outcome === 'open')) throw conflict(FLAGS_OPEN);
  }

  /** Nothing is open between the teams, and both have entered everything. */
  private checkSettled(state: ScoringState): void {
    this.checkFlags(state);
    if (SIDES.some((s) => !state.seats.some((seat) => seat.side === s && seat.doneAt))) {
      throw conflict(NOT_DONE);
    }
  }

  private async write(
    tx: TenantTx,
    ctx: ClubCtx,
    fixtureId: string,
    signOff: Pick<
      Prisma.MatchSignOffUncheckedCreateInput,
      'role' | 'method' | 'recordHash' | 'reason' | 'appointedName' | 'side' | 'deviceId'
    > & { name?: string },
  ): Promise<void> {
    await tx.matchSignOff.create({
      data: {
        ...signOff,
        organisationId: ctx.orgId,
        fixtureId,
        userId: ctx.userId,
        name: signOff.name ?? (await scorerName(tx, ctx.userId)),
        signedAt: new Date(),
      },
    });
    await this.states.touchState(tx, ctx, fixtureId);
    await refreshVerification(tx, fixtureId);
  }
}
