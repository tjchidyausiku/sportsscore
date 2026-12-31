import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { FixtureStatus, MatchEvent, Role, ScoringOp as ScoringOpRow } from '@ss/db';
import { originOf, type NotifyJob } from '@ss/jobs';
import type { SportRegistry } from '@ss/sport-engine';
import { audit, notFound, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, lockFixture } from '../competitions/common';
import { LivePublisher } from '../live/live-publisher.service';
import { NotifyQueueService } from '../live/notify-queue.service';
import { divisionOfFixture, EVENT_NOT_FOUND, sportDefinitionOfDivision } from '../matches/common';
import {
  checkPeriod,
  EventsService,
  mayReplace,
  type LogEventInput,
} from '../matches/events.service';
import { LineupsService } from '../matches/lineups.service';
import { MatchStateService } from '../matches/match-state.service';
import { bumpDivisions, enqueueBumped, type BumpedDivision } from '../matches/results-version';
import { ResultsService } from '../matches/results.service';
import { StandingsQueueService } from '../matches/standings-queue.service';
import { RESULT_ROLES } from '../orgs/role-grants';
import { SPORT_REGISTRY } from '../sports/sport-registry.provider';
import { syncSchema, type ScoringOp, type SyncInput } from './dto';
import { newsOf, newsWithout, sameScore } from './news';
import { PackService, scoreOfResult, scorerName, type ScoringState } from './pack.service';

export interface OpResult {
  opId: string;
  /**
   * `held`: an admin has called the match off. Nothing is stored for the operation, so the
   * phone keeps it and sends it again: once the match is reinstated, it is applied.
   */
  outcome: 'applied' | 'duplicate' | 'rejected' | 'held';
  /** Why it was rejected: an i18n key. */
  error?: string;
}

export interface SyncResult {
  /** One for each operation, in the order they were sent. */
  results: OpResult[];
  state: ScoringState;
}

const INVALID = 'scoring.invalid';
const TAKEN_OVER = 'scoring.takenOver';
const FINISHED = 'scoring.finished';
const NOT_FINISHED = 'scoring.notFinished';
const RESULT_ENTERED = 'scoring.resultEntered';
const EVENT_REMOVED = 'scoring.eventRemoved';
const OTHER_SCORE = 'scoring.otherScore';
const FORBIDDEN = 'orgs.forbidden';

type EventRef = NonNullable<Extract<ScoringOp, { kind: 'event' }>['replaces']>;

/** The answers that mean "this operation is wrong", whenever it is sent. */
const REJECTING = [400, 403, 404, 409];

/** A lineup may come from any phone, and a sign-off changes nothing that is being scored. */
const takesMatch = (op: ScoringOp): boolean => op.kind !== 'lineup' && op.kind !== 'signOff';

type OpKind = ScoringOp['kind'];

/** What an abandoned match does not take: its clock and its end. Actions still count. */
const ENDING: readonly OpKind[] = ['clock', 'finish', 'signOff'];
/** What a match that is not played does not take: everything but lineups. */
const SCORING: readonly OpKind[] = [...ENDING, 'event', 'void'];

/** Postponed or cancelled: nothing can be scored, so no phone holds the match either. */
const isOff = (status: FixtureStatus): boolean => status === 'POSTPONED' || status === 'CANCELLED';

/**
 * The kinds that wait until an admin reinstates the match. They are not wrong: the phone was
 * offline, or the match is played after all.
 */
const heldIn = (status: FixtureStatus): readonly OpKind[] =>
  isOff(status) ? SCORING : status === 'ABANDONED' ? ENDING : [];

/** Another phone holds the match. It ends the batch: it is not the operation that is wrong. */
class TakenOverException extends ConflictException {
  constructor(holderName: string) {
    super({ message: TAKEN_OVER, holderName });
  }
}

/** Rolls a transaction back when it finds that the operation was already answered. */
class AlreadyAnswered extends Error {
  constructor(readonly result: OpResult) {
    super('operation already answered');
  }
}

/** Rolls a transaction back when the operation has to wait for an admin. */
class Held extends Error {
  constructor() {
    super('operation held');
  }
}

/** What a correction needs of the event that it replaces. */
type Replaced = Pick<MatchEvent, 'data' | 'seq' | 'type' | 'teamId'>;

/** One batch on its way through. */
interface Batch {
  ctx: ClubCtx;
  fixtureId: string;
  divisionId: string;
  deviceId: string;
  /** The server's time for a time on the phone, however wrong the phone's clock is. */
  serverTime: (at: number) => Date;
  /** The sender may do more than set lineups. */
  mayScore: boolean;
  /** It does more than set lineups, so no other phone may hold the match. */
  scores: boolean;
  ops: readonly ScoringOp[];
  /** The operation is the void half of a correction: the event comes again in this batch. */
  corrected: (op: ScoringOp) => boolean;
  /**
   * The kinds that wait because an earlier operation of the batch does. An admin may reinstate
   * the match at any moment, and what follows must not overtake what came before it.
   */
  behind: readonly OpKind[];
  /** What followers may be told, of the operations that have committed. */
  news: NotifyJob[];
}

/** What is left to do once an operation has committed. */
interface Applied {
  /** The divisions whose table must be computed again. */
  bumped: BumpedDivision[];
  news: NotifyJob[];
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
    const mayScore = ctx.roles.some((r) => (RESULT_ROLES as readonly Role[]).includes(r));
    const batch: Batch = {
      ctx,
      fixtureId,
      divisionId: await divisionOfFixture(ctx.db, fixtureId),
      deviceId: input.deviceId,
      serverTime: (at) => new Date(receivedAt - Math.max(0, input.sentAt - at)),
      mayScore,
      scores: mayScore && input.ops.some((op) => op.kind !== 'lineup'),
      ops: input.ops,
      corrected: (op) =>
        op.kind === 'void' &&
        input.ops.some(
          (o) =>
            o.kind === 'event' &&
            o.replaces !== undefined &&
            o.replaces.eventId === op.eventId &&
            o.replaces.eventOpId === op.eventOpId,
        ),
      behind: [],
      news: [],
    };
    if (batch.scores) await this.enter(batch, input.ops, input.takeOver ?? false);
    const results: OpResult[] = [];
    try {
      for (const op of input.ops) results.push(await this.answer(batch, op));
    } finally {
      // Once for the batch, also when it stopped halfway: what was applied stays. A repeated
      // operation may have been applied by a request that failed before it came to this.
      const applied = results.some((r) => r.outcome === 'applied' || r.outcome === 'duplicate');
      if (applied) this.live.changed(ctx.orgId, fixtureId);
      this.notify.announce(batch.news);
    }
    return { results, state: await this.packs.state(ctx, fixtureId) };
  }

  /**
   * Refuses the batch when another phone holds the match, unless it takes over.
   * Otherwise its phone holds the match from here on, unless the batch has nothing
   * new that takes a free match: it may only sign off, be a repeat of the batch that
   * finished the match, or have to wait because the match was called off.
   */
  private enter(batch: Batch, ops: readonly ScoringOp[], takeOver: boolean): Promise<void> {
    return batch.ctx.db.$transaction(async (tx) => {
      await lockFixture(tx, batch.fixtureId);
      const { status } = await this.fixtureOf(tx, batch.fixtureId);
      if (isOff(status)) return;
      if (takeOver && (await this.otherHolder(tx, batch)) !== null) return this.claim(tx, batch);
      await this.assertHolder(tx, batch);
      const waits = heldIn(status);
      const taking = ops.filter((op) => takesMatch(op) && !waits.includes(op.kind));
      const opIds = new Set(taking.map((op) => op.opId));
      const known = await tx.scoringOp.count({
        where: { fixtureId: batch.fixtureId, opId: { in: [...opIds] } },
      });
      if (known < opIds.size) await this.claim(tx, batch);
    });
  }

  /** The user who scores on another phone; null when the match is free or held by this one. */
  private async otherHolder(tx: TenantTx, batch: Batch): Promise<{ userId: string | null } | null> {
    const state = await tx.matchState.findUnique({
      where: { fixtureId: batch.fixtureId },
      select: { deviceId: true, scorerUserId: true },
    });
    if (!state || state.deviceId === null || state.deviceId === batch.deviceId) return null;
    return { userId: state.scorerUserId };
  }

  private async assertHolder(tx: TenantTx, batch: Batch): Promise<void> {
    const other = await this.otherHolder(tx, batch);
    if (other) throw new TakenOverException(await scorerName(tx, other.userId));
  }

  private async claim(tx: TenantTx, batch: Batch): Promise<void> {
    const { ctx, fixtureId, deviceId } = batch;
    const holder = { deviceId, scorerUserId: ctx.userId };
    const { count } = await tx.matchState.updateMany({ where: { fixtureId }, data: holder });
    if (count > 0) return;
    const score = await this.states.liveScoreOf(tx, fixtureId);
    await tx.matchState.create({
      data: {
        organisationId: ctx.orgId,
        fixtureId,
        homeScore: score.home,
        awayScore: score.away,
        ...holder,
      },
    });
  }

  private async answer(batch: Batch, op: ScoringOp): Promise<OpResult> {
    if (op.kind !== 'lineup' && !batch.mayScore) return this.reject(batch, op, FORBIDDEN);
    let applied: Applied;
    try {
      applied = await this.applyOnce(batch, op);
    } catch (err) {
      if (err instanceof AlreadyAnswered) return err.result;
      if (err instanceof TakenOverException) throw err;
      if (err instanceof Held) {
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
    batch.news.push(...applied.news);
    await enqueueBumped(this.queue, batch.ctx.orgId, applied.bumped);
    return { opId: op.opId, outcome: 'applied' };
  }

  private applyOnce(batch: Batch, op: ScoringOp): Promise<Applied> {
    const { ctx, fixtureId } = batch;
    return ctx.db.$transaction(async (tx) => {
      // Lock order: the division before the fixture. A repeated finish rolls this back.
      const bumped = op.kind === 'finish' ? await bumpDivisions(tx, [batch.divisionId]) : [];
      await lockFixture(tx, fixtureId);
      const { status } = await this.fixtureOf(tx, fixtureId);
      // Another phone may have taken over since the batch began.
      if (batch.scores && !isOff(status)) await this.assertHolder(tx, batch);
      const before = await this.findAnswer(tx, fixtureId, op.opId);
      if (before) throw new AlreadyAnswered(before);
      if ([...heldIn(status), ...batch.behind].includes(op.kind)) throw new Held();
      // A finish earlier in the batch, or an admin, may have released the match.
      if (takesMatch(op)) await this.claim(tx, batch);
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
      await tx.scoringOp.create({
        data: { organisationId: ctx.orgId, fixtureId, opId: op.opId, kind: op.kind },
      });
      return { bumped, news };
    });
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
      case 'finish': {
        const { resultSource } = await this.fixtureOf(tx, fixtureId);
        // An admin decided this; a phone that was offline must not undo it.
        if (resultSource === 'MANUAL') throw new ConflictException({ message: RESULT_ENTERED });
        return this.results.finishIn(tx, ctx, fixtureId, resultsVersion, batch.serverTime(op.at));
      }
      case 'signOff':
        return this.signOff(tx, batch, op);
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
    const signed = { name: op.name, signedAt: batch.serverTime(op.at) };
    await tx.matchSignOff.upsert({
      where: { fixtureId_role: { fixtureId, role: op.role } },
      create: { organisationId: ctx.orgId, fixtureId, role: op.role, ...signed },
      update: signed,
    });
    await this.states.touchState(tx, ctx, fixtureId);
    // The role only: a captain may be a child, and audit data is kept.
    await audit(tx, ctx, 'match.signOff', 'Fixture', fixtureId, { role: op.role });
  }
}
