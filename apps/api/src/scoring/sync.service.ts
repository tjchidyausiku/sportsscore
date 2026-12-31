import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { FixtureStatus, MatchEvent, ScoringOp as ScoringOpRow } from '@ss/db';
import { originOf, type NotifyJob } from '@ss/jobs';
import type { SportRegistry } from '@ss/sport-engine';
import { audit, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { NotifyQueueService } from '../live/notify-queue.service';
import { EVENT_NOT_FOUND, sportDefinitionOfDivision, TEAM_NOT_IN_FIXTURE } from '../matches/common';
import {
  checkPeriod,
  EventsService,
  mayReplace,
  type LogEventInput,
} from '../matches/events.service';
import { LineupsService } from '../matches/lineups.service';
import { MatchStateService } from '../matches/match-state.service';
import { bumpDivisions, enqueueBumped, type BumpedDivision } from '../matches/results-version';
import { ResultRenewalService } from '../matches/result-renewal.service';
import { ResultsService } from '../matches/results.service';
import { StandingsQueueService } from '../matches/standings-queue.service';
import {
  assertNotSettled,
  FINISHED,
  publicVerificationOf,
  refreshVerification,
} from '../matches/verification';
import { appointedReferee } from '../officials/appointments.service';
import { FORBIDDEN } from '../orgs/org-access.guard';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { refOf, syncSchema, type EventRef, type ScoringOp, type SyncInput } from './dto';
import { FlagsService, NOT_TWO_TEAM } from './flags.service';
import { newsOf, newsWithout, sameScore } from './news';
import { PackService, scoreOfResult, type ScoringState } from './pack.service';
import {
  isTwoTeam,
  NoAccess,
  openMatch,
  Refused,
  SeatsService,
  sideOf,
  type Claim,
  type Need,
  type Part,
  type Phone,
  type Refusal,
  type SideKey,
} from './seats';

export interface OpResult {
  opId: string;
  /**
   * `held`: an admin has called the match off. Nothing is stored for the operation, so the
   * phone keeps it and sends it again: once the match is reinstated, it is applied. The same for
   * a typed sign-off of somebody who may not give one now, with an `error`: the right may come
   * back.
   * `taken`: another phone has the `part` of the match that it needs. `forbidden`: the user may
   * not act for the team of `part`. Nothing is stored for these either.
   */
  outcome: 'applied' | 'duplicate' | 'rejected' | 'held' | Refusal['outcome'];
  part?: Part;
  /** Of `taken`: the user of the other phone. It may be empty. */
  holderName?: string;
  /** Why it was rejected or forbidden, or held for want of a right: an i18n key. */
  error?: string;
}

export interface SyncResult {
  /** One for each operation, in the order they were sent. */
  results: OpResult[];
  state: ScoringState;
}

const INVALID = 'scoring.invalid';
const NOT_FINISHED = 'scoring.notFinished';
const RESULT_ENTERED = 'scoring.resultEntered';
const EVENT_REMOVED = 'scoring.eventRemoved';
const OTHER_SCORE = 'scoring.otherScore';
const SIGN_ONLINE = 'scoring.signOnline';

/** The answers that mean "this operation is wrong", whenever it is sent. */
const REJECTING = [400, 403, 404, 409];

type OpKind = ScoringOp['kind'];

/** What an abandoned match does not take: its clock and its end. Actions still count. */
const ENDING: readonly OpKind[] = ['clock', 'finish', 'signOff', 'done'];
/** What a match that is not played does not take: everything but lineups. */
const SCORING: readonly OpKind[] = [...ENDING, 'event', 'void', 'flag', 'withdrawFlag'];

/** Postponed or cancelled: nothing can be scored, so no phone takes anything either. */
const isOff = (status: FixtureStatus): boolean => status === 'POSTPONED' || status === 'CANCELLED';

/** What the public match shows. The others may only change whether its result is confirmed. */
const PUBLIC_KINDS: readonly OpKind[] = ['lineup', 'clock', 'event', 'void', 'finish'];

/**
 * What changes the match, or says that it should be: see `assertNotSettled`. `done` may give the
 * phone a seat, and with it make the match one of two teams.
 */
const CHANGING: readonly OpKind[] = ['lineup', 'event', 'void', 'flag', 'finish', 'done'];

/**
 * The kinds that wait until an admin reinstates the match. They are not wrong: the phone was
 * offline, or the match is played after all.
 */
const heldIn = (status: FixtureStatus): readonly OpKind[] =>
  isOff(status) ? SCORING : status === 'ABANDONED' ? ENDING : [];

/** Rolls a transaction back when it finds that the operation was already answered. */
class AlreadyAnswered extends Error {
  constructor(readonly result: OpResult) {
    super('operation already answered');
  }
}

/** Rolls a transaction back when the operation has to wait for an admin. */
class Held extends Error {
  /** `alone`: what comes after it need not wait. */
  constructor(readonly alone = false) {
    super('operation held');
  }
}

/** What a correction needs of the event that it replaces. */
type Replaced = Pick<MatchEvent, 'data' | 'seq' | 'type' | 'teamId'>;

const isSame = (a: EventRef, b: EventRef): boolean =>
  a.eventId === b.eventId && a.eventOpId === b.eventOpId;

/** One batch on its way through. */
interface Batch {
  ctx: ClubCtx;
  /** Who sends it, for the seats. */
  phone: Phone;
  fixtureId: string;
  divisionId: string;
  deviceId: string;
  /** The server's time for a time on the phone, however wrong the phone's clock is. */
  serverTime: (at: number) => Date;
  ops: readonly ScoringOp[];
  /** The operation is the void half of a correction: the event comes again in this batch. */
  corrected: (op: ScoringOp) => boolean;
  /**
   * The kinds that wait because an earlier operation of the batch does. An admin may reinstate
   * the match at any moment, and what follows must not overtake what came before it.
   */
  behind: readonly OpKind[];
  /** What was applied now, and not by an earlier request. */
  applied: Set<string>;
  /**
   * What another phone has, or the user may not do, by part. It stays so until the batch ends,
   * whatever happens meanwhile: here too nothing may overtake what came before it.
   */
  refusals: Map<Part, Refusal>;
  /** The operations that got such an answer. What is about one of them gets the same. */
  refused: Map<string, Refusal>;
  /** What followers may be told, of the operations that have committed. */
  news: NotifyJob[];
  /** What has committed changed the public match. */
  shown: boolean;
}

/** What is left to do once an operation has committed. */
interface Applied {
  /** The divisions whose table must be computed again. */
  bumped: BumpedDivision[];
  news: NotifyJob[];
  /** It changed the public match. */
  shown: boolean;
}

function parse(body: unknown): SyncInput {
  const parsed = syncSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  const path = parsed.error.issues[0]?.path.join('.') ?? '';
  throw new BadRequestException({ message: INVALID, path });
}

function answered(row: Pick<ScoringOpRow, 'opId' | 'errorKey'>): OpResult {
  return row.errorKey === null
    ? { opId: row.opId, outcome: 'duplicate' }
    : { opId: row.opId, outcome: 'rejected', error: row.errorKey };
}

/** The error key of a rule the operation broke; null for a failure that may pass. */
function ruleBroken(err: unknown): string | null {
  if (!(err instanceof HttpException) || !REJECTING.includes(err.getStatus())) return null;
  const response = err.getResponse();
  const message = typeof response === 'object' && 'message' in response ? response.message : null;
  return typeof message === 'string' ? message : null;
}

@Injectable()
export class SyncService {
  constructor(
    @Inject(SPORT_REGISTRY) private readonly registry: SportRegistry,
    private readonly events: EventsService,
    private readonly lineups: LineupsService,
    private readonly results: ResultsService,
    private readonly states: MatchStateService,
    private readonly queue: StandingsQueueService,
    private readonly packs: PackService,
    private readonly seats: SeatsService,
    private readonly flags: FlagsService,
    private readonly renewal: ResultRenewalService,
    private readonly live: LivePublisher,
    private readonly notify: NotifyQueueService,
  ) {}

  /**
   * Applies a phone's operations in order, each exactly once, and answers with the
   * match as it then is. Each has its own transaction, together with the row that
   * remembers its answer, so a batch that fails halfway can simply be sent again.
   */
  async sync(ctx: ClubCtx, fixtureId: string, body: unknown): Promise<SyncResult> {
    const receivedAt = Date.now();
    const input = parse(body);
    const { match } = await openMatch(ctx.db, ctx.userId, fixtureId);
    const { deviceId } = input;
    const batch: Batch = {
      ctx,
      phone: { ctx, match, deviceId },
      fixtureId,
      divisionId: match.divisionId,
      deviceId,
      serverTime: (at) => new Date(receivedAt - Math.max(0, input.sentAt - at)),
      ops: input.ops,
      corrected: (op) =>
        op.kind === 'void' &&
        input.ops.some((o) => o.kind === 'event' && o.replaces && isSame(o.replaces, op)),
      behind: [],
      applied: new Set(),
      refusals: new Map(),
      refused: new Map(),
      news: [],
      shown: false,
    };
    const { take = [], cover = [] } = input;
    if (take.length + cover.length > 0) await this.take(batch, take, cover);
    const results: OpResult[] = [];
    try {
      for (const op of input.ops) results.push(await this.answer(batch, op));
    } finally {
      // Once for the batch, also when it stopped halfway: what was applied stays. A repeated
      // operation may have been applied by a request that failed before it came to this.
      const shown = batch.shown || results.some((r) => r.outcome === 'duplicate');
      const renewed = await this.renewal.renew(ctx, fixtureId);
      if (shown && !renewed) this.live.changed(ctx.orgId, fixtureId);
      this.notify.announce(batch.news);
    }
    return { results, state: await this.packs.state(ctx, fixtureId) };
  }

  /** Before anything else, and once: what the batch then needs is claimed one by one. */
  private async take(
    batch: Batch,
    parts: readonly Part[],
    cover: readonly SideKey[],
  ): Promise<void> {
    const { ctx, fixtureId, phone } = batch;
    batch.shown = await ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      const before = await publicVerificationOf(tx, fixtureId);
      const { status } = await this.fixtureOf(tx, fixtureId);
      if (!isOff(status)) await this.seats.take(tx, phone, parts, cover);
      return (await publicVerificationOf(tx, fixtureId)) !== before;
    });
  }

  private async answer(batch: Batch, op: ScoringOp): Promise<OpResult> {
    let applied: Applied;
    try {
      applied = await this.applyOnce(batch, op);
    } catch (err) {
      if (err instanceof AlreadyAnswered) return err.result;
      if (err instanceof NoAccess) throw err;
      if (err instanceof Refused) return this.refuse(batch, op, err.refusal);
      if (err instanceof Held) {
        if (err.alone) return { opId: op.opId, outcome: 'held', error: FORBIDDEN.message };
        // An action may be about one before it, and the end of the match is about all of them.
        // On an abandoned match, only what belongs to its end waits for each other.
        if (!ENDING.includes(op.kind)) batch.behind = SCORING;
        else if (batch.behind.length === 0) batch.behind = ENDING;
        return { opId: op.opId, outcome: 'held' };
      }
      const key = ruleBroken(err);
      if (key === null) throw err;
      const result = await this.reject(batch, op, key);
      batch.news.push(...(await this.newsOfRefused(batch, op, result.error)));
      return result;
    }
    batch.applied.add(op.opId);
    batch.news.push(...applied.news);
    batch.shown ||= applied.shown;
    await enqueueBumped(this.queue, batch.ctx.orgId, applied.bumped);
    return { opId: op.opId, outcome: 'applied' };
  }

  /** Another phone has what the operation needs, or the user may not do it. */
  private async refuse(batch: Batch, op: ScoringOp, refusal: Refusal): Promise<OpResult> {
    batch.refusals.set(refusal.part, refusal);
    batch.refused.set(op.opId, refusal);
    const ref = op.kind === 'event' ? op.replaces : undefined;
    const voided = batch.ops.some(
      (o) => o.kind === 'void' && ref && isSame(o, ref) && batch.applied.has(o.opId),
    );
    if (voided) batch.news.push(...(await this.newsOfRefused(batch, op, undefined)));
    return { opId: op.opId, ...refusal };
  }

  private applyOnce(batch: Batch, op: ScoringOp): Promise<Applied> {
    const { ctx, fixtureId } = batch;
    return ctx.db.$transaction(async (tx) => {
      // Lock order: the division before the fixture. A repeated finish rolls this back.
      const bumped = op.kind === 'finish' ? await bumpDivisions(tx, [batch.divisionId]) : [];
      await lockFixture(tx, fixtureId);
      const { status } = await this.fixtureOf(tx, fixtureId);
      const before = await this.findAnswer(tx, fixtureId, op.opId);
      if (before) throw new AlreadyAnswered(before);
      if ([...heldIn(status), ...batch.behind].includes(op.kind)) throw new Held();
      const claim = await this.seats.check(tx, batch.phone, await this.needOf(tx, batch, op));
      await this.checkKind(tx, batch, op, claim);
      const verified = await publicVerificationOf(tx, fixtureId);
      const replaced =
        op.kind === 'event' && op.replaces
          ? await this.assertReplaceable(tx, batch, op.replaces)
          : null;
      const news = await newsOf(
        tx,
        { organisationId: ctx.orgId, fixtureId },
        // The score in between is none.
        batch.corrected(op) ? null : op,
        replaced,
        batch.serverTime(op.at),
        () => sportDefinitionOfDivision(tx, this.registry, batch.divisionId),
        () => this.apply(tx, batch, op, replaced, bumped[0]?.version ?? 0),
      );
      // The end of the match has released the clock.
      if (op.kind !== 'finish') await this.seats.save(tx, batch.phone, claim);
      if (op.kind === 'done') {
        await this.seats.done(tx, batch.phone, claim, op.side, batch.serverTime(op.at));
      }
      await tx.scoringOp.create({
        data: { organisationId: ctx.orgId, fixtureId, opId: op.opId, kind: op.kind },
      });
      const shown =
        PUBLIC_KINDS.includes(op.kind) || (await publicVerificationOf(tx, fixtureId)) !== verified;
      return { bumped, news, shown };
    });
  }

  /** What some kinds need besides the seat. */
  private async checkKind(tx: TenantTx, batch: Batch, op: ScoringOp, claim: Claim): Promise<void> {
    const { rights, twoTeam } = claim.board;
    if (CHANGING.includes(op.kind)) await assertNotSettled(tx, batch.fixtureId, rights);
    if (op.kind === 'flag') this.flags.checkRaise(claim, batch.phone, op);
    if (op.kind === 'done' && !isTwoTeam(claim)) {
      throw new ConflictException({ message: NOT_TWO_TEAM });
    }
    if (op.kind === 'signOff') {
      if (twoTeam) throw new ConflictException({ message: SIGN_ONLINE });
      // The typed sign-off is for admins and neutral scorers, from any phone.
      if (!rights.all) throw new Held(true);
    }
  }

  /**
   * What the operation needs of the match. Throws the answer that an earlier operation of the
   * batch got, when that settles this one too.
   */
  private async needOf(tx: TenantTx, batch: Batch, op: ScoringOp): Promise<Need> {
    const { match } = batch.phone;
    const ref = refOf(op);
    const aboutOp = op.kind === 'withdrawFlag' ? op.flagOpId : ref?.eventOpId;
    const about = aboutOp === undefined ? undefined : batch.refused.get(aboutOp);
    if (about) throw new Refused(about);
    const sides = new Set<SideKey>();
    if (op.kind === 'lineup' || op.kind === 'event') {
      const side = sideOf(match, op.teamId);
      if (!side) throw invalid(TEAM_NOT_IN_FIXTURE);
      sides.add(side);
    }
    if (op.kind === 'flag' || op.kind === 'done') {
      // The entry that a flag is about is the other team's, and stays as it is.
      sides.add(op.side);
    } else if (op.kind === 'withdrawFlag') {
      const earlier = batch.ops.slice(0, batch.ops.indexOf(op));
      const side = await this.flags.sideOf(tx, batch.fixtureId, op.flagOpId, earlier);
      if (side) sides.add(side);
    } else {
      const replaced = ref && (await this.sideOfRef(tx, batch, op, ref));
      if (replaced) sides.add(replaced);
    }
    const need = {
      sides: [...sides],
      seats: op.kind !== 'lineup',
      clock: op.kind === 'clock' || op.kind === 'finish',
    };
    for (const part of need.clock ? (['clock'] as const) : need.sides) {
      const before = batch.refusals.get(part);
      // A lineup does not need the seat that another phone has.
      if (before && (need.seats || before.outcome === 'forbidden')) throw new Refused(before);
    }
    return need;
  }

  /** The side of the event that `op` is about; null when nobody has heard of that event. */
  private async sideOfRef(
    tx: TenantTx,
    batch: Batch,
    op: ScoringOp,
    ref: EventRef,
  ): Promise<SideKey | null> {
    const event = await this.eventOf(tx, batch.fixtureId, ref);
    if (event) return sideOf(batch.phone.match, event.teamId);
    // The server refused it for good, but the phone logged it for a team.
    const before = batch.ops.slice(0, batch.ops.indexOf(op));
    const logged = before.find((o) => o.opId === ref.eventOpId);
    return logged?.kind === 'event' ? sideOf(batch.phone.match, logged.teamId) : null;
  }

  /** Remembers a rejection, unless the same operation was answered in the meantime. */
  private reject(batch: Batch, op: ScoringOp, errorKey: string): Promise<OpResult> {
    const { ctx, fixtureId } = batch;
    return ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, fixtureId);
      const before = await this.findAnswer(tx, fixtureId, op.opId);
      if (before) return before;
      const row = await tx.scoringOp.create({
        data: { organisationId: ctx.orgId, fixtureId, opId: op.opId, kind: op.kind, errorKey },
      });
      return answered(row);
    });
  }

  /**
   * The event of a correction was refused, but its void had been applied without a word: what
   * that changed may be news after all.
   */
  private newsOfRefused(
    batch: Batch,
    op: ScoringOp,
    errorKey: string | undefined,
  ): Promise<NotifyJob[]> | [] {
    const ref = op.kind === 'event' ? op.replaces : undefined;
    // Then the event had been removed before, and the void changed nothing.
    if (!ref || errorKey === EVENT_REMOVED) return [];
    const { ctx, fixtureId } = batch;
    return ctx.db.$transaction(async (tx) => {
      const replaced =
        (await this.eventOf(tx, fixtureId, ref)) ?? (await this.beforeRefused(tx, batch, ref));
      if (!replaced) return [];
      const sport = await sportDefinitionOfDivision(tx, this.registry, batch.divisionId);
      return newsWithout(tx, { organisationId: ctx.orgId, fixtureId }, replaced, sport);
    });
  }

  /** Call it with the fixture locked, so that the answer cannot be on its way. */
  private async findAnswer(
    tx: TenantTx,
    fixtureId: string,
    opId: string,
  ): Promise<OpResult | null> {
    const row = await tx.scoringOp.findFirst({ where: { fixtureId, opId } });
    return row && answered(row);
  }

  private async apply(
    tx: TenantTx,
    batch: Batch,
    op: ScoringOp,
    replaced: Replaced | null,
    resultsVersion: number,
  ): Promise<void> {
    const { ctx, fixtureId } = batch;
    switch (op.kind) {
      case 'lineup':
        await this.lineups.replaceLineupIn(tx, ctx, fixtureId, op.teamId, op.entries);
        return;
      case 'clock':
        return this.setClock(tx, batch, op);
      case 'event': {
        // Other points, or for the other team, are another score.
        const same =
          replaced !== null &&
          sameScore(
            await sportDefinitionOfDivision(tx, this.registry, batch.divisionId),
            replaced,
            op,
          );
        const origin: LogEventInput['origin'] = same
          ? originOf(replaced)
          : { at: batch.serverTime(op.at).toISOString() };
        await this.events.logEventIn(tx, ctx, fixtureId, {
          type: op.type,
          teamId: op.teamId,
          playerId: op.playerId,
          secondaryPlayerId: op.secondaryPlayerId,
          position: op.position,
          period: op.period,
          clockMs: op.clockMs,
          clientId: op.opId,
          origin,
        });
        if (op.answers !== undefined) {
          const side = sideOf(batch.phone.match, op.teamId);
          await this.flags.answer(tx, ctx, fixtureId, op.answers, side);
        }
        return;
      }
      case 'void':
        await this.events.voidEventIn(
          tx,
          ctx,
          fixtureId,
          await this.eventToVoid(tx, batch, op),
          batch.deviceId,
        );
        return;
      case 'flag':
        return this.flags.raise(tx, batch.phone, op);
      case 'withdrawFlag':
        return this.flags.withdraw(tx, ctx, fixtureId, op);
      case 'finish': {
        const { resultSource } = await this.fixtureOf(tx, fixtureId);
        // An admin decided this; a phone that was offline must not undo it.
        if (resultSource === 'MANUAL') throw new ConflictException({ message: RESULT_ENTERED });
        if (await this.results.isCurrent(tx, fixtureId)) {
          // It has this result already, and perhaps the signatures of the teams.
          return this.states.releaseClock(tx, ctx, fixtureId);
        }
        return this.results.finishIn(tx, ctx, fixtureId, resultsVersion, batch.serverTime(op.at));
      }
      case 'signOff':
        return this.signOff(tx, batch, op);
      case 'done':
        // The seat holds it: see `applyOnce`.
        return;
    }
  }

  private async fixtureOf(tx: TenantTx, fixtureId: string) {
    const fixture = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { status: true, resultSource: true, homeResult: true, awayResult: true },
    });
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    return fixture;
  }

  private async setClock(
    tx: TenantTx,
    batch: Batch,
    op: Extract<ScoringOp, { kind: 'clock' }>,
  ): Promise<void> {
    const { ctx, fixtureId } = batch;
    const { status } = await this.fixtureOf(tx, fixtureId);
    if (status === 'COMPLETED') throw new ConflictException({ message: FINISHED });
    checkPeriod(await sportDefinitionOfDivision(tx, this.registry, batch.divisionId), op.period);
    // A match at a break has started; a stopped clock that was only set has not.
    if (status === 'SCHEDULED' && (op.running || op.periodEnded)) {
      await tx.fixture.update({ where: { id: fixtureId }, data: { status: 'LIVE' } });
    }
    await this.states.touchState(tx, ctx, fixtureId);
    const before = await tx.matchState.findUniqueOrThrow({
      where: { fixtureId },
      select: { period: true },
    });
    if (op.period > before.period) {
      await this.states.goesOn(tx, fixtureId, batch.serverTime(op.at));
    }
    await tx.matchState.update({
      where: { fixtureId },
      data: {
        period: op.period,
        running: op.running,
        periodEnded: op.periodEnded,
        elapsedMs: op.elapsedMs,
        anchorAt: batch.serverTime(op.at),
      },
    });
  }

  private async eventToVoid(
    tx: TenantTx,
    batch: Batch,
    op: Extract<ScoringOp, { kind: 'void' }>,
  ): Promise<string> {
    if (op.eventId !== undefined) return op.eventId;
    const event = await tx.matchEvent.findFirst({
      where: { fixtureId: batch.fixtureId, clientId: op.eventOpId },
      select: { id: true },
    });
    if (!event) throw notFound(EVENT_NOT_FOUND);
    return event.id;
  }

  /**
   * A correction is a void and the event again. When someone else had voided that event, the
   * void changed nothing, and the event must stay away. So must every later correction in a
   * row that a phone made before it heard of that: each names the one before it, which was
   * refused for this reason. One that was refused for another reason was only wrong itself, and
   * its correction may be right. Gives the event that is replaced, if there is one.
   */
  private async assertReplaceable(
    tx: TenantTx,
    batch: Batch,
    ref: EventRef,
  ): Promise<Replaced | null> {
    const { fixtureId, deviceId } = batch;
    const { eventOpId } = ref;
    const event = await this.eventOf(tx, fixtureId, ref);
    const removed = event
      ? !mayReplace(event, deviceId)
      : eventOpId !== undefined &&
        (await tx.scoringOp.count({
          where: { fixtureId, opId: eventOpId, errorKey: EVENT_REMOVED },
        })) > 0;
    if (removed) throw new ConflictException({ message: EVENT_REMOVED });
    return event ?? this.beforeRefused(tx, batch, ref);
  }

  private eventOf(
    tx: TenantTx,
    fixtureId: string,
    { eventId, eventOpId }: EventRef,
  ): Promise<Replaced | null> {
    return tx.matchEvent.findFirst({
      where: { fixtureId, ...(eventId === undefined ? { clientId: eventOpId } : { id: eventId }) },
      select: { data: true, seq: true, type: true, teamId: true },
    });
  }

  /** The event that a refused correction of this batch was to replace: it is still that one. */
  private async beforeRefused(tx: TenantTx, batch: Batch, ref: EventRef): Promise<Replaced | null> {
    // Each step goes back in the batch, so this ends.
    let end = batch.ops.length;
    for (let next: EventRef | undefined = ref; next?.eventOpId !== undefined;) {
      const { eventOpId } = next;
      end = batch.ops.slice(0, end).findIndex((o) => o.opId === eventOpId);
      const op = end < 0 ? undefined : batch.ops[end];
      next = op?.kind === 'event' ? op.replaces : undefined;
      const event = next && (await this.eventOf(tx, batch.fixtureId, next));
      if (event) return event;
    }
    return null;
  }

  private async signOff(
    tx: TenantTx,
    batch: Batch,
    op: Extract<ScoringOp, { kind: 'signOff' }>,
  ): Promise<void> {
    const { ctx, fixtureId } = batch;
    const { status, homeResult, awayResult } = await this.fixtureOf(tx, fixtureId);
    if (status !== 'COMPLETED') throw new ConflictException({ message: NOT_FINISHED });
    // The result, not the live score: actions may have arrived since.
    const official = scoreOfResult(homeResult, awayResult);
    if (official?.home !== op.homeScore || official.away !== op.awayScore) {
      throw new ConflictException({ message: OTHER_SCORE });
    }
    const signed = {
      method: 'typed',
      name: op.name,
      appointedName: op.role === 'REFEREE' ? await appointedReferee(tx, fixtureId) : null,
      signedAt: batch.serverTime(op.at),
    } as const;
    await tx.matchSignOff.upsert({
      where: { fixtureId_role: { fixtureId, role: op.role } },
      create: { organisationId: ctx.orgId, fixtureId, role: op.role, ...signed },
      update: signed,
    });
    await this.states.touchState(tx, ctx, fixtureId);
    await refreshVerification(tx, fixtureId);
    // The role only: a captain may be a child, and audit data is kept.
    await audit(tx, ctx, 'match.signOff', 'Fixture', fixtureId, { role: op.role });
  }
}
