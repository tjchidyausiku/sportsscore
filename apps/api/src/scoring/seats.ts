import { ForbiddenException, Injectable } from '@nestjs/common';
import type { MatchSeat, SeatKind } from '@ss/db';
import { isId, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND } from '../competitions/common';
import { MatchStateService } from '../matches/match-state.service';
import { isSettled, recordChanged } from '../matches/verification';
import { FORBIDDEN } from '../orgs/org-access.guard';
import { linkedTeamsOf, teamAccessOf } from '../orgs/team-access';
import { grantedTeam } from './grants';

export type SideKey = 'home' | 'away';
/** What one phone at a time has of a match. */
export type Part = SideKey | 'clock';

export const SIDES = ['home', 'away'] as const satisfies readonly SideKey[];

export const TEAM_FORBIDDEN = 'scoring.teamForbidden';

/** A match as far as it matters who may record it. None of this ever changes. */
export interface SeatMatch {
  fixtureId: string;
  divisionId: string;
  /** The team of each side. */
  teams: Record<SideKey, string>;
}

/** What somebody may record of a match without covering for a team. */
export interface Rights {
  /** Admins and neutral scorers. */
  all: boolean;
  /**
   * The sides whose team the person is linked to, with a team role; or the one that they joined
   * this match for with a code.
   */
  linked: ReadonlySet<SideKey>;
  /** All of it comes from a code, and ends with that. */
  byCode: boolean;
}

/** Who sends: a user, on a phone. */
export interface Phone {
  ctx: ClubCtx;
  match: SeatMatch;
  deviceId: string;
}

/** Why an operation was not taken from this phone. Nothing is stored for it. */
export type Refusal =
  | { outcome: 'taken'; part: Part; holderName: string }
  | { outcome: 'forbidden'; part: SideKey; error: typeof TEAM_FORBIDDEN };

/** Rolls a transaction back when the phone or its user may not do this. */
export class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.outcome);
  }
}

/** The person may record nothing (any more) in this match. It ends the request. */
export class NoAccess extends ForbiddenException {
  constructor() {
    super(FORBIDDEN);
  }
}

/** What an operation needs. */
export interface Need {
  /** The sides that it writes for. */
  sides: readonly SideKey[];
  /** Whether it needs their seats too, and not only the right to act for them. */
  seats: boolean;
  clock: boolean;
}

/** Who has what, read under the fixture's lock. */
interface Board {
  rights: Rights;
  seats: Partial<Record<SideKey, MatchSeat>>;
  clock: { deviceId: string; userId: string | null } | null;
  twoTeam: boolean;
  revision: number;
}

/** What the phone has from now on. `SeatsService.save` writes it. */
export interface Claim {
  board: Board;
  sides: readonly SideKey[];
  clock: boolean;
}

/** The side of a team; null when it does not play in the match. */
export const sideOf = ({ teams }: SeatMatch, teamId: string): SideKey | null =>
  SIDES.find((side) => teams[side] === teamId) ?? null;

const mayRecord = ({ all, linked }: Rights, side: SideKey): boolean => all || linked.has(side);

/** The sides that the person may record without covering. */
export const sidesOf = (rights: Rights): SideKey[] =>
  SIDES.filter((side) => mayRecord(rights, side));

/** Of those, the ones whose team the person is linked to. */
export const teamSidesOf = ({ linked }: Rights): SideKey[] =>
  SIDES.filter((side) => linked.has(side));

const hasRights = (rights: Rights): boolean => sidesOf(rights).length > 0;

/** Whether two teams record the match, once the phone has what it claims. */
export const isTwoTeam = ({ board, sides }: Claim): boolean =>
  board.twoTeam || sides.some((side) => kindFor(board.rights, side) !== 'neutral');

function kindFor({ all, linked }: Rights, side: SideKey): SeatKind {
  if (linked.has(side)) return 'team';
  return all ? 'neutral' : 'covering';
}

/**
 * What the user may record. It reads the roles too, and does not trust those that the request
 * came with: a batch takes a while, and a right that was removed counts at once.
 *
 * A code never counts beside a link: nobody acts for one team as a member and for the other as a
 * stand-in.
 */
export async function rightsOf(db: TenantTx, userId: string, match: SeatMatch): Promise<Rights> {
  const { fixtureId, teams } = match;
  const memberships = await db.membership.findMany({ where: { userId }, select: { role: true } });
  const roles = memberships.map((m) => m.role);
  const access = await teamAccessOf(db, userId, roles);
  // An admin may be linked to a team as well, and then records as that team.
  const teamIds = access.all ? await linkedTeamsOf(db, userId, roles) : access.teamIds;
  const linked = SIDES.filter((side) => teamIds.has(teams[side]));
  if (linked.length > 0) return { all: access.all, linked: new Set(linked), byCode: false };
  const joined = await grantedTeam(db, userId, fixtureId);
  const side = joined === null ? null : sideOf(match, joined);
  return { all: access.all, linked: new Set(side ? [side] : []), byCode: !access.all && !!side };
}

/** The match and what the caller may record of it: 404 without a match, 403 without a side. */
export async function openMatch(
  db: TenantTx,
  userId: string,
  fixtureId: string,
): Promise<{ match: SeatMatch; rights: Rights }> {
  const fixture = isId(fixtureId)
    ? await db.fixture.findUnique({
        where: { id: fixtureId },
        select: { divisionId: true, homeTeamId: true, awayTeamId: true },
      })
    : null;
  if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
  const { divisionId, homeTeamId, awayTeamId } = fixture;
  const match = { fixtureId, divisionId, teams: { home: homeTeamId, away: awayTeamId } };
  const rights = await rightsOf(db, userId, match);
  if (!hasRights(rights)) throw new NoAccess();
  return { match, rights };
}

/** The name of the user of a phone, for others who record the match to see. */
export async function scorerName(db: TenantTx, userId: string | null): Promise<string> {
  if (userId === null) return '';
  const user = await db.user.findUnique({ where: { id: userId }, select: { displayName: true } });
  return user?.displayName ?? '';
}

/**
 * Which phone records which side of a match, and which one runs its clock. Every method works
 * in the caller's transaction, which must hold the fixture's row lock: what is read here then
 * stands until the commit, and two phones can never both get a side.
 */
@Injectable()
export class SeatsService {
  constructor(private readonly states: MatchStateService) {}

  /**
   * Checks that the phone may do what needs this, and gives what it then has. Rights come
   * before seats: whoever may not act for a team is told so, whichever phone has its side.
   * Writes nothing, so that a refused operation leaves the match as it was.
   */
  async check(tx: TenantTx, phone: Phone, need: Need): Promise<Claim> {
    const board = await this.read(tx, phone);
    const { rights, seats, clock } = board;
    for (const side of need.sides) {
      if (!mayRecord(rights, side) && !this.covers(board, phone, side)) {
        throw new Refused({ outcome: 'forbidden', part: side, error: TEAM_FORBIDDEN });
      }
    }
    // Without a side there is no such answer, and refusing it for good would lose it.
    if (need.sides.length === 0 && !hasRights(rights)) throw new NoAccess();
    const taken = async (part: Part, userId: string | null) =>
      new Refused({ outcome: 'taken', part, holderName: await scorerName(tx, userId) });
    for (const side of need.seats ? need.sides : []) {
      const seat = seats[side];
      if (!seat || seat.deviceId === phone.deviceId) continue;
      // The team itself need not ask whoever stands in for it.
      if (seat.kind === 'covering' && rights.linked.has(side)) continue;
      throw await taken(side, seat.userId);
    }
    if (need.clock && clock && clock.deviceId !== phone.deviceId) {
      throw await taken('clock', clock.userId);
    }
    return { board, sides: need.seats ? need.sides : [], clock: need.clock };
  }

  /**
   * Takes those `parts` that the person may have, whoever has them now, and leaves the others.
   * Of `cover`, it takes only sides that nobody has: a phone names these without asking anyone,
   * so they never leave another phone, whatever the person's rights.
   *
   * Nothing of a match that is settled for the person: a new seat can make it one of two teams,
   * and that would undo what the league confirmed.
   */
  async take(
    tx: TenantTx,
    phone: Phone,
    parts: readonly Part[],
    cover: readonly SideKey[],
  ): Promise<void> {
    const board = await this.read(tx, phone);
    if (!hasRights(board.rights)) return;
    if (await isSettled(tx, phone.match.fixtureId, board.rights)) return;
    const sides = SIDES.filter((side) => {
      if (!board.seats[side]) return parts.includes(side) || cover.includes(side);
      const may = mayRecord(board.rights, side) || this.coveredBy(board, phone, side);
      return parts.includes(side) && may;
    });
    await this.save(tx, phone, { board, sides, clock: parts.includes('clock') });
  }

  /**
   * Writes who has what from now on. Call it after the operation's own writes: when they have
   * raised the match's revision, a new seat raises it no further.
   */
  async save(tx: TenantTx, phone: Phone, claim: Claim): Promise<void> {
    const { board, sides, clock } = claim;
    const { ctx, deviceId, match } = phone;
    const { fixtureId } = match;
    const mine = (held: { deviceId: string; userId: string | null } | null | undefined) =>
      held?.deviceId === deviceId && held.userId === ctx.userId;
    const takesClock = clock && !mine(board.clock);
    let changed = takesClock;
    for (const side of sides) {
      const seat = board.seats[side];
      const kind = kindFor(board.rights, side);
      if (mine(seat) && seat?.kind === kind) continue;
      const holder = { deviceId, userId: ctx.userId, kind };
      await tx.matchSeat.upsert({
        where: { fixtureId_side: { fixtureId, side } },
        create: { organisationId: ctx.orgId, fixtureId, side, ...holder },
        // Another phone has not said that it is done.
        update: seat?.deviceId === deviceId ? holder : { ...holder, doneAt: null },
      });
      changed = true;
    }
    if (!changed) return;
    await this.raise(tx, phone, board);
    const twoTeam = isTwoTeam(claim);
    await tx.matchState.update({
      where: { fixtureId },
      data: { twoTeam, ...(takesClock ? { deviceId, scorerUserId: ctx.userId } : {}) },
    });
    // The names typed on one phone agreed to another way of recording. And from now on the
    // result follows the entries, also those that arrived after it.
    if (twoTeam && !board.twoTeam) await recordChanged(tx, fixtureId);
  }

  /**
   * The team of the side has entered everything. Call it after `save`, which gives the phone
   * the seat. It stays so until another phone takes the side or the match goes on: see
   * `MatchStateService.goesOn`.
   */
  async done(tx: TenantTx, phone: Phone, { board }: Claim, side: SideKey, at: Date): Promise<void> {
    const { count } = await tx.matchSeat.updateMany({
      where: { fixtureId: phone.match.fixtureId, side, doneAt: null },
      data: { doneAt: at },
    });
    if (count > 0) await this.raise(tx, phone, board);
  }

  /** Raises the match's revision, unless this transaction has done so since it read `board`. */
  private async raise(tx: TenantTx, { ctx, match }: Phone, { revision }: Board): Promise<void> {
    const { fixtureId } = match;
    const state = await tx.matchState.findUnique({
      where: { fixtureId },
      select: { revision: true },
    });
    if ((state?.revision ?? 0) === revision) await this.states.touchState(tx, ctx, fixtureId);
  }

  /** The phone stands in for the team of this side, for as long as its user has a side here. */
  private covers({ rights, seats }: Board, { deviceId }: Phone, side: SideKey): boolean {
    const seat = seats[side];
    return seat?.kind === 'covering' && seat.deviceId === deviceId && hasRights(rights);
  }

  /** Also on another phone: the one that somebody covered a side with may be lost or flat. */
  private coveredBy(board: Board, phone: Phone, side: SideKey): boolean {
    const seat = board.seats[side];
    const own = seat?.kind === 'covering' && seat.userId === phone.ctx.userId;
    return own || this.covers(board, phone, side);
  }

  private async read(tx: TenantTx, { ctx, match }: Phone): Promise<Board> {
    const { fixtureId } = match;
    const rights = await rightsOf(tx, ctx.userId, match);
    const rows = await tx.matchSeat.findMany({ where: { fixtureId } });
    const state = await tx.matchState.findUnique({
      where: { fixtureId },
      select: { deviceId: true, scorerUserId: true, twoTeam: true, revision: true },
    });
    const seats: Board['seats'] = {};
    for (const seat of rows) {
      // Whoever may record nothing here any more covers for nobody: that side is free.
      const over =
        seat.kind === 'covering' &&
        seat.userId !== ctx.userId &&
        (seat.userId === null || !hasRights(await rightsOf(tx, seat.userId, match)));
      if (!over) seats[seat.side] = seat;
    }
    return {
      rights,
      seats,
      clock:
        state?.deviceId == null ? null : { deviceId: state.deviceId, userId: state.scorerUserId },
      twoTeam: state?.twoTeam ?? false,
      revision: state?.revision ?? 0,
    };
  }
}
