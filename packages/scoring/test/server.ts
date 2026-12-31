import {
  ApiError,
  type EventRef,
  type EventView,
  type FixtureStatus,
  type MatchFlag,
  type MatchPart,
  type ScoringOp,
  type ScoringState,
  type Seat,
  type SideKey,
  type SyncInput,
  type SyncOpResult,
  type SyncResult,
} from '@ss/sdk';
import { liveScore } from '@ss/sport-engine';
import { football } from '@ss/sports';
import { eventOf, flagOf, iso, SERVER_NOW, stateOf } from './fixtures';

export type Request = SyncInput & { orgId: string; fixtureId: string; userId: string };
type Refusal = Pick<SyncOpResult, 'part' | 'holderName' | 'error'> & {
  outcome: 'taken' | 'forbidden';
};
/** Admins and neutral scorers may record `all`; others only the sides of their teams. */
type Rights = { all?: boolean; linked?: SideKey[] };

const SIDES = ['home', 'away'] as const;
const ENDING = ['clock', 'finish', 'signOff', 'done'];
const CHANGING = ['lineup', 'event', 'void', 'flag', 'finish', 'done'];
const SCORING = [...ENDING, 'event', 'void', 'flag', 'withdrawFlag'];
export const EVENT_NOT_FOUND = 'results.eventNotFound';
export const EVENT_REMOVED = 'scoring.eventRemoved';
const FLAG_NOT_FOUND = 'scoring.flagNotFound';
/** A result of 5-4 that an admin typed. */
const TYPED = {
  status: 'COMPLETED',
  resultSource: 'MANUAL',
  officialScore: { home: 5, away: 4 },
} as const;

const refOf = (op: ScoringOp): EventRef | undefined =>
  op.kind === 'void'
    ? op
    : op.kind === 'event'
      ? op.replaces
      : op.kind === 'flag'
        ? op.about
        : undefined;
/** The operation that another one is about. */
const aboutOp = (op: ScoringOp): string | undefined =>
  op.kind === 'withdrawFlag' ? op.flagOpId : refOf(op)?.eventOpId;

/**
 * Keeps one match by the rules of apps/api/src/scoring: each operation is answered once and
 * for good, or not stored at all. The order of the checks is the API's, and like the API it
 * knows what an unanswered operation is about only from the same request.
 */
export class FakeServer {
  readonly requests: Request[] = [];
  readonly events: EventView[] = [];
  /** Null for an operation that was applied, or why it was rejected. */
  readonly answers = new Map<string, string | null>();
  /** What goes wrong with the next requests, in order; null lets one through. */
  readonly faults: ((() => unknown) | null)[] = [];
  /** Runs once a request has been applied, before its answer arrives. */
  afterApply: (() => Promise<void> | void) | null = null;
  /** Operations that make the whole batch malformed. */
  readonly malformed = new Set<string>();
  readonly rejects = new Map<string, string>();
  /** A rule of the sport or of lineups: why an operation is wrong for good, as things are. */
  rule: (op: ScoringOp) => string | null = () => null;
  /** What an admin has set. */
  status: FixtureStatus = 'LIVE';
  /** Every operation that was applied, in order. */
  readonly applied: ScoringOp[] = [];
  typed = false;
  revision = 1;
  /** Of anyone who is not in here: all. */
  readonly rights = new Map<string, Rights>();
  readonly seats = new Map<SideKey, { deviceId: string; userId: string; kind: Seat['kind'] }>();
  clockPhone: { deviceId: string; userId: string } | null = null;
  readonly flags: (MatchFlag & { also: string[] })[] = [];
  /** Actions that an admin removed, by the id of the phone. */
  readonly overruled = new Set<string>();
  readonly done = new Set<SideKey>();
  /** An admin has confirmed the result. */
  league = false;
  private twoTeam = false;
  /** Every time that a phone got a side which another phone had. */
  readonly moves: { side: SideKey; from: Seat['kind']; to: Seat['kind']; deviceId: string }[] = [];
  private clock: Partial<ScoringState> = { period: 1 };
  private official: ScoringState['officialScore'] = null;
  private readonly voidedBy = new Map<string, string | null>();

  scoring = this.client('u1').scoring;

  /** The API as this user calls it. */
  client(userId: string) {
    return {
      scoring: {
        sync: (orgId: string, fixtureId: string, input: SyncInput): Promise<SyncResult> =>
          this.sync({ orgId, fixtureId, userId, ...input }),
      },
    };
  }

  /** Another phone has these from now on. */
  give(userId: string, ...parts: MatchPart[]): void {
    this.revision += 1;
    for (const part of parts) this.claim(part, `phone of ${userId}`, userId);
  }

  /** What an admin makes of an open flag. */
  decide(flag: MatchFlag, outcome: 'upheld' | 'dismissed'): void {
    this.revision += 1;
    flag.outcome = outcome;
    const event = outcome === 'upheld' && this.events.find((e) => e.id === flag.about);
    if (!event) return;
    event.voided = true;
    this.voidedBy.set(event.id, null);
    if (event.clientId !== null) this.overruled.add(event.clientId);
    this.settleAbout(event);
  }

  mySides = (userId: string): SideKey[] => SIDES.filter((side) => this.mayRecord(userId, side));
  teamSides = (userId: string): SideKey[] =>
    SIDES.filter((side) => this.rights.get(userId)?.linked?.includes(side));

  state(): ScoringState {
    const score = liveScore(
      football,
      this.events.map((e) => ({
        id: e.id,
        seq: e.seq,
        type: e.type,
        side: e.teamId as SideKey,
        clockMs: e.clockMs,
        voided: e.voided,
      })),
    );
    return stateOf({
      ...this.clock,
      revision: this.revision,
      serverNow: iso(SERVER_NOW),
      events: this.events.map((e) => ({ ...e })),
      homeScore: score.home,
      awayScore: score.away,
      status: this.status,
      officialScore: this.official,
      resultSource: this.official && 'EVENTS',
      seats: SIDES.flatMap((side) => {
        const seat = this.seats.get(side);
        if (!seat) return [];
        const { deviceId, userId, kind } = seat;
        const doneAt = this.done.has(side) ? iso(SERVER_NOW) : null;
        return [{ side, deviceId, name: userId, kind, doneAt }];
      }),
      clockPhone: this.clockPhone && {
        deviceId: this.clockPhone.deviceId,
        name: this.clockPhone.userId,
      },
      twoTeam: this.twoTeam,
      verification: this.verification(),
      flags: this.flags.map(({ also: _, ...f }) => ({ ...f })),
      ...(this.typed ? TYPED : {}),
    });
  }

  private verification(): ScoringState['verification'] {
    if (this.status !== 'COMPLETED' || !this.official || this.typed || !this.twoTeam) return null;
    return this.league ? 'league' : 'provisional';
  }

  /** An admin has confirmed the result, and this user may not act for every team. */
  private isSettled(userId: string): boolean {
    const { all = false } = this.rights.get(userId) ?? { all: true };
    return this.verification() === 'league' && !all;
  }

  private mayRecord(userId: string, side: SideKey): boolean {
    const { all = false, linked = [] } = this.rights.get(userId) ?? { all: true };
    return all || linked.includes(side);
  }

  private kindOf(side: SideKey, userId: string): Seat['kind'] {
    if (this.rights.get(userId)?.linked?.includes(side)) return 'team';
    return this.mayRecord(userId, side) ? 'neutral' : 'covering';
  }

  private claim(part: MatchPart, deviceId: string, userId: string): boolean {
    if (part === 'clock') {
      const mine = this.clockPhone?.deviceId === deviceId && this.clockPhone.userId === userId;
      this.clockPhone = { deviceId, userId };
      return !mine;
    }
    const kind = this.kindOf(part, userId);
    const seat = this.seats.get(part);
    this.seats.set(part, { deviceId, userId, kind });
    this.twoTeam ||= kind !== 'neutral';
    if (seat && seat.deviceId !== deviceId) {
      this.done.delete(part);
      this.moves.push({ side: part, from: seat.kind, to: kind, deviceId });
    }
    return seat?.deviceId !== deviceId || seat.userId !== userId || seat.kind !== kind;
  }

  /** The seat as it counts for this user: whoever has no side here any more covers for nobody. */
  private seatOf(side: SideKey, userId: string) {
    const seat = this.seats.get(side);
    const isOver =
      seat?.kind === 'covering' && seat.userId !== userId && this.mySides(seat.userId).length === 0;
    return isOver ? undefined : seat;
  }

  private covers(deviceId: string, userId: string, side: SideKey): boolean {
    const seat = this.seatOf(side, userId);
    return seat?.kind === 'covering' && seat.deviceId === deviceId;
  }

  private async sync(request: Request): Promise<SyncResult> {
    this.requests.push(request);
    const { ops, take = [], cover = [], deviceId, userId } = request;
    const fault = this.faults.shift();
    if (fault) throw fault();
    if (ops.length > 100 || ops.some((op) => this.malformed.has(op.opId))) {
      throw new ApiError(400, 'scoring.invalid', { path: 'ops.0' });
    }
    if (this.mySides(userId).length === 0) throw new ApiError(403, 'orgs.forbidden');
    if (this.status !== 'POSTPONED' && !this.isSettled(userId)) {
      const taken = [...SIDES, 'clock' as const].filter((part) => {
        if (part === 'clock') return take.includes(part);
        const seat = this.seatOf(part, userId);
        if (!seat) return take.includes(part) || cover.includes(part);
        const isOwn =
          this.covers(deviceId, userId, part) ||
          (seat.kind === 'covering' && seat.userId === userId);
        return take.includes(part) && (isOwn || this.mayRecord(userId, part));
      });
      const changed = taken.map((part) => this.claim(part, deviceId, userId));
      if (changed.includes(true)) this.revision += 1;
    }
    const results = this.answerAll(request);
    // The result of two teams follows the entries.
    if (this.verification() !== null) {
      const { homeScore: home, awayScore: away } = this.state();
      this.official = { home, away };
    }
    const answer = { results, state: this.state() };
    await this.afterApply?.();
    return answer;
  }

  private answerAll({ ops, deviceId, userId }: Request): SyncOpResult[] {
    let behind: string[] = [];
    const refusals = new Map<MatchPart, Refusal>();
    const refused = new Map<string, Refusal>();
    return ops.map((op, i): SyncOpResult => {
      const { opId } = op;
      const before = this.answers.get(opId);
      if (before !== undefined) {
        return before === null
          ? { opId, outcome: 'duplicate' }
          : { opId, outcome: 'rejected', error: before };
      }
      const waits =
        this.status === 'ABANDONED' ? ENDING : this.status === 'POSTPONED' ? SCORING : [];
      if ([...waits, ...behind].includes(op.kind)) {
        if (!ENDING.includes(op.kind)) behind = SCORING;
        else if (behind.length === 0) behind = ENDING;
        return { opId, outcome: 'held' };
      }
      const sides = this.sidesOf(op, ops.slice(0, i));
      const refusal =
        refused.get(aboutOp(op) ?? '') ??
        this.earlier(op, sides, refusals) ??
        this.refusalOf(op, sides, deviceId, userId);
      if (refusal) {
        refusals.set(refusal.part as MatchPart, refusal);
        refused.set(opId, refusal);
        return { opId, ...refusal };
      }
      const mayType = this.rights.get(userId)?.all ?? !this.rights.has(userId);
      if (op.kind === 'signOff' && !this.twoTeam && !mayType) {
        return { opId, outcome: 'held', error: 'orgs.forbidden' };
      }
      const error = this.rejects.get(opId) ?? this.rule(op) ?? this.broken(op, deviceId, userId);
      this.answers.set(opId, error);
      if (error !== null) return { opId, outcome: 'rejected', error };
      const flags = JSON.stringify(this.flags.map(({ also: _, ...f }) => f));
      this.applied.push(op);
      this.apply(op, deviceId);
      // A flag that there is already, or one that has ended, changes nothing.
      const isFlag = op.kind === 'flag' || op.kind === 'withdrawFlag';
      if (!isFlag || JSON.stringify(this.flags.map(({ also: _, ...f }) => f)) !== flags) {
        this.revision += 1;
      }
      if (op.kind === 'clock') this.claim('clock', deviceId, userId);
      if (isFlag || op.kind === 'event' || op.kind === 'void' || op.kind === 'done') {
        for (const side of sides) this.claim(side, deviceId, userId);
      }
      if (op.kind === 'done') this.done.add(op.side);
      return { opId, outcome: 'applied' };
    });
  }

  private eventOf = (ref: EventRef): EventView | undefined =>
    this.events.find((e) =>
      ref.eventId === undefined ? e.clientId === ref.eventOpId : e.id === ref.eventId,
    );

  private flagOf = (opId: string) =>
    this.flags.find((f) => f.opId === opId || f.also.includes(opId));

  private sidesOf(op: ScoringOp, before: ScoringOp[]): SideKey[] {
    if (op.kind === 'flag' || op.kind === 'done') return [op.side];
    if (op.kind === 'withdrawFlag') {
      const raised = before.find((o) => o.opId === op.flagOpId);
      const side =
        this.flagOf(op.flagOpId)?.bySide ?? (raised?.kind === 'flag' ? raised.side : undefined);
      return side ? [side] : [];
    }
    const sides = new Set<string>();
    if (op.kind === 'lineup' || op.kind === 'event') sides.add(op.teamId);
    const ref = refOf(op);
    if (ref) {
      const logged = before.find((o) => o.opId === ref.eventOpId);
      const team =
        this.eventOf(ref)?.teamId ?? (logged?.kind === 'event' ? logged.teamId : undefined);
      if (team !== undefined) sides.add(team);
    }
    return [...sides] as SideKey[];
  }

  /** A part that was refused once stays so until the batch ends. */
  private earlier(op: ScoringOp, sides: SideKey[], refusals: Map<MatchPart, Refusal>) {
    const parts = op.kind === 'clock' || op.kind === 'finish' ? (['clock'] as const) : sides;
    return parts
      .map((part) => refusals.get(part))
      .find((r) => r && (op.kind !== 'lineup' || r.outcome === 'forbidden'));
  }

  private refusalOf(
    op: ScoringOp,
    sides: SideKey[],
    deviceId: string,
    userId: string,
  ): Refusal | null {
    for (const part of sides) {
      if (!this.mayRecord(userId, part) && !this.covers(deviceId, userId, part)) {
        return { outcome: 'forbidden', part, error: 'scoring.teamForbidden' };
      }
    }
    for (const part of op.kind === 'lineup' ? [] : sides) {
      const seat = this.seatOf(part, userId);
      if (!seat || seat.deviceId === deviceId) continue;
      if (seat.kind === 'covering' && this.rights.get(userId)?.linked?.includes(part)) continue;
      return { outcome: 'taken', part, holderName: seat.userId };
    }
    const needsClock = op.kind === 'clock' || op.kind === 'finish';
    if (needsClock && this.clockPhone && this.clockPhone.deviceId !== deviceId) {
      return { outcome: 'taken', part: 'clock', holderName: this.clockPhone.userId };
    }
    return null;
  }

  /** The rule that the operation breaks, whenever it is sent. */
  private broken(op: ScoringOp, deviceId: string, userId: string): string | null {
    if (this.isSettled(userId) && CHANGING.includes(op.kind)) return 'scoring.finished';
    if (op.kind === 'withdrawFlag') return this.flagOf(op.flagOpId) ? null : FLAG_NOT_FOUND;
    if (op.kind === 'signOff' && this.twoTeam) return 'scoring.signOnline';
    if (op.kind === 'done' && !this.twoTeam && this.kindOf(op.side, userId) === 'neutral') {
      return 'scoring.flagNotTwoTeam';
    }
    if (op.kind === 'flag') {
      if (!this.twoTeam && this.kindOf(op.side, userId) === 'neutral') {
        return 'scoring.flagNotTwoTeam';
      }
      const other = op.side === 'home' ? 'away' : 'home';
      if (this.seatOf(other, userId)?.deviceId === deviceId) return 'scoring.flagSamePhone';
      if (!op.about) return null;
      const event = this.eventOf(op.about);
      if (!event) return EVENT_NOT_FOUND;
      if (event.teamId === op.side) return 'scoring.flagOwnEntry';
      const before = this.flags.filter((f) => f.about === event.id && f.bySide === op.side);
      const isOpen = before.some((f) => f.outcome === 'open');
      const isDecided = before.some((f) => f.outcome === 'dismissed');
      return isDecided && !isOpen && !event.voided ? 'scoring.flagDecided' : null;
    }
    if (op.kind === 'void') return this.eventOf(op) ? null : EVENT_NOT_FOUND;
    if (op.kind === 'clock' && this.state().status === 'COMPLETED') return 'scoring.finished';
    if (op.kind === 'finish' && this.typed) return 'scoring.resultEntered';
    if (op.kind === 'event' && op.replaces) {
      const event = this.eventOf(op.replaces);
      const removed = event
        ? this.voidedBy.get(event.id) !== deviceId
        : this.answers.get(op.replaces.eventOpId ?? '') === EVENT_REMOVED;
      if (removed) return EVENT_REMOVED;
    }
    return null;
  }

  private settleAbout(event: EventView): void {
    for (const f of this.flags) {
      if (f.about === event.id && f.outcome === 'open') f.outcome = 'corrected';
    }
  }

  private apply(op: ScoringOp, deviceId: string): void {
    if (op.kind === 'event') {
      const { opId: clientId, type, teamId, playerId = null, period, clockMs } = op;
      this.events.push(
        eventOf(this.events.length + 1, { clientId, type, teamId, playerId, period, clockMs }),
      );
      if (this.status === 'SCHEDULED') this.status = 'LIVE';
      const asked = this.flags.find((f) => f.id === op.answers);
      if (asked?.outcome === 'open' && asked.about === null && asked.bySide !== teamId) {
        asked.outcome = 'corrected';
      }
    } else if (op.kind === 'withdrawFlag') {
      const raised = this.flagOf(op.flagOpId);
      if (raised?.outcome === 'open') raised.outcome = 'withdrawn';
    } else if (op.kind === 'flag') {
      const event = op.about && this.eventOf(op.about);
      const open = this.flags.find(
        (f) => event && f.about === event.id && f.bySide === op.side && f.outcome === 'open',
      );
      if (open) {
        open.also.push(op.opId);
        return;
      }
      const { opId, side: bySide, missing = null, note = null } = op;
      const about = event?.id ?? null;
      const outcome = event?.voided ? 'corrected' : 'open';
      const n = this.flags.length + 1;
      this.flags.push({ ...flagOf(n, { opId, bySide, about, missing, note, outcome }), also: [] });
    } else if (op.kind === 'void') {
      const event = this.eventOf(op) as EventView;
      if (!event.voided) this.voidedBy.set(event.id, deviceId);
      else if (this.voidedBy.get(event.id) === deviceId) this.voidedBy.set(event.id, null);
      event.voided = true;
      this.settleAbout(event);
    } else if (op.kind === 'clock') {
      const { period, running, periodEnded, elapsedMs } = op;
      this.clock = { period, running, periodEnded, elapsedMs, anchorAt: iso(op.at) };
      if (this.status === 'SCHEDULED' && (running || periodEnded)) this.status = 'LIVE';
    } else if (op.kind === 'finish') {
      const { homeScore: home, awayScore: away } = this.state();
      this.official = { home, away };
      this.status = 'COMPLETED';
      this.clockPhone = null;
    }
  }
}
