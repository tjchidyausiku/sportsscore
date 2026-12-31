import {
  SIGN_OFF_ROLES,
  type EventRef,
  type FixtureStatus,
  type LineupEntryInput,
  type ScoringOp,
  type SideKey,
  type SignOff,
} from '@ss/sdk';
import {
  liveScore,
  MatchError,
  matchMinute,
  onField,
  periodOf,
  periodWindow,
  reduceMatch,
  type LineupInput,
  type MatchEventInput,
  type MatchSummary,
  type SportDefinition,
} from '@ss/sport-engine';
import { elapsedAt, shownClock } from './clock';
import {
  fromServer,
  isNote,
  NO_CONTROL_CHARS,
  raise,
  settleAbout,
  settleAnswered,
  withdraw,
  type Flag,
} from './flags';
import { isHeld } from './held';
import { changed, isMade, NOTHING_NEW, recordOf, renewed, type Agreement } from './record';
import { claimKind, recordsHere, SIDES, sidesOfOp, withoutEffect } from './sides';
import type { ClockState, LocalEvent, LocalMatch, Problem, StoredPack, ThisPhone } from './types';

type Op<Kind extends ScoringOp['kind']> = Extract<ScoringOp, { kind: Kind }>;

/** The limits of the API: beyond them it refuses the operation. */
export const MAX_EXTRA_PERIODS = 10;
const MAX_CLOCK_MS = 24 * 60 * 60 * 1000;
const MAX_SIDE_VALUE = 99_999;
const MAX_NAME = 120;
export const MAX_LINEUP = 60;
const MAX_SHIRT_NUMBER = 999;
const MAX_PHONE_TIME = Date.UTC(2100, 0, 1);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** An event of the match, from the server or still waiting to be sent. */
interface MatchEvent {
  opId: string | null;
  eventId: string | null;
  seq: number;
  type: string;
  side: SideKey;
  playerId: string | null;
  secondaryPlayerId: string | null;
  position: string | null;
  period: number | null;
  clockMs: number;
  voided: boolean;
  /** A void found it voided already, so its correction must not bring it back. */
  gone?: boolean;
  sent: boolean;
}

/** The match while operations are applied to it. Each one gives a new match or, refused, the same. */
interface Match extends Agreement {
  clock: ClockState;
  lineups: Record<SideKey, LineupEntryInput[]>;
  events: MatchEvent[];
  flags: Flag[];
  /** The sides that have entered everything, and when they said so, by the server's time. */
  done: ReadonlyMap<SideKey, number>;
  /** The sides that this phone has. */
  here: ReadonlySet<SideKey>;
  /** Corrections that have no effect because someone else had removed the event, by `opId`. */
  removed: ReadonlySet<string>;
}

/** The server's reason for refusing a correction of what someone else removed. */
const EVENT_REMOVED = 'scoring.eventRemoved';

/** What stays the same for a whole projection. */
interface Context {
  def: SportDefinition;
  teams: Record<SideKey, string>;
  /** Add it to the phone's time to get the server's. */
  serverAheadMs: number;
  /** The name of the appointed referee. */
  referee: string | null;
  /** Whether an operation for this side makes the match one of two teams. */
  isOfTeam: (side: SideKey) => boolean;
}

const isBetween = (n: unknown, min: number, max: number): n is number =>
  Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
const isMs = (n: unknown): boolean => isBetween(n, 0, MAX_CLOCK_MS);
const isId = (id: unknown): boolean => typeof id === 'string' && ID.test(id);

/** Postponed and cancelled matches take lineups only. */
const isPlayable = (status: FixtureStatus): boolean =>
  status !== 'POSTPONED' && status !== 'CANCELLED';

function isPeriod(def: SportDefinition, period: number): boolean {
  if (period > def.periods.count + MAX_EXTRA_PERIODS) return false;
  try {
    periodWindow(def, period);
    return true;
  } catch {
    return false;
  }
}

const isPosition = (def: SportDefinition, key: string): boolean =>
  def.positions.some((p) => p.key === key);

const sideOf = ({ teams }: Context, teamId: string): SideKey | null =>
  teamId === teams.home ? 'home' : teamId === teams.away ? 'away' : null;

function toInput(e: MatchEvent): MatchEventInput {
  return {
    id: e.eventId ?? e.opId ?? '',
    seq: e.seq,
    type: e.type,
    side: e.side,
    ...(e.playerId === null ? {} : { playerId: e.playerId }),
    ...(e.secondaryPlayerId === null ? {} : { secondaryPlayerId: e.secondaryPlayerId }),
    clockMs: e.clockMs,
    ...(e.period === null ? {} : { period: e.period }),
    ...(e.position === null ? {} : { position: e.position }),
    voided: e.voided,
  };
}

function toLineups(lineups: Match['lineups']): Record<SideKey, LineupInput[]> {
  const side = (entries: LineupEntryInput[]) =>
    entries.map(({ playerId, starter, position }) => ({
      playerId,
      starter,
      ...(position == null ? {} : { position }),
    }));
  return { home: side(lineups.home), away: side(lineups.away) };
}

/** The result the events make, or the key of the rule that stops it. */
function resultOf(def: SportDefinition, m: Match): { summary?: MatchSummary; error?: string } {
  let summary: MatchSummary;
  try {
    summary = reduceMatch(def, {
      lineups: toLineups(m.lineups),
      events: m.events.map(toInput),
      ...(m.clock.period > 0 ? { periodsPlayed: m.clock.period } : {}),
    });
  } catch (err) {
    return { error: err instanceof MatchError ? err.key : 'results.invalid' };
  }
  const { home, away } = summary;
  if ([home, away].some((s) => Object.values(s).some((n) => n < 0 || n > MAX_SIDE_VALUE))) {
    return { summary, error: 'results.invalid' };
  }
  if (!def.allowsDraw && home.score === away.score) {
    return { summary, error: 'results.drawNotAllowed' };
  }
  return { summary };
}

/** The key of what stops a finish, in the order in which the server looks. */
function finishProblem(def: SportDefinition, m: Match): string | null {
  if (m.status === 'ABANDONED') return 'scoring.finished';
  if (m.resultSource === 'MANUAL') return 'scoring.resultEntered';
  if (!isPlayable(m.status)) return 'fixtures.notPlayable';
  return resultOf(def, m).error ?? null;
}

function isEntry(def: SportDefinition, e: LineupEntryInput | null): boolean {
  if (!e || !isId(e.playerId) || typeof e.starter !== 'boolean') return false;
  if (e.shirtNumber != null && !isBetween(e.shirtNumber, 0, MAX_SHIRT_NUMBER)) return false;
  return e.position == null || isPosition(def, e.position);
}

function setLineup(ctx: Context, m: Match, op: Op<'lineup'>): Match {
  const side = sideOf(ctx, op.teamId);
  if (side === null || !Array.isArray(op.entries) || op.entries.length > MAX_LINEUP) return m;
  if (!op.entries.every((e) => isEntry(ctx.def, e))) return m;
  const players = new Set(op.entries.map((e) => e.playerId));
  const others = m.lineups[side === 'home' ? 'away' : 'home'];
  if (players.size !== op.entries.length || others.some((e) => players.has(e.playerId))) {
    return m;
  }
  const entries = op.entries
    .map(({ playerId, starter, shirtNumber, position }) => ({
      playerId,
      starter,
      shirtNumber: shirtNumber ?? null,
      position: position ?? null,
    }))
    // The server's order: starters first, then by shirt number, those without one last.
    .sort(
      (a, b) =>
        Number(b.starter) - Number(a.starter) ||
        (a.shirtNumber ?? Number.MAX_VALUE) - (b.shirtNumber ?? Number.MAX_VALUE) ||
        (a.playerId < b.playerId ? -1 : 1),
    );
  return changed({ ...m, lineups: { ...m.lineups, [side]: entries } });
}

function setClock({ def, serverAheadMs }: Context, m: Match, op: Op<'clock'>): Match {
  const { period, running, periodEnded, elapsedMs } = op;
  if (!isPlayable(m.status) || m.status === 'COMPLETED' || m.status === 'ABANDONED') return m;
  if (!isPeriod(def, period) || !isMs(elapsedMs) || (running && periodEnded)) return m;
  // A match at a break has started; a stopped clock that was only set has not.
  const starts = m.status === 'SCHEDULED' && (running || periodEnded);
  // Another period gives more to enter. Who said so after it began knew of it.
  const stays = (saidAt: number) => period <= m.clock.period || saidAt >= op.at + serverAheadMs;
  return {
    ...m,
    done: new Map([...m.done].filter(([, saidAt]) => stays(saidAt))),
    status: starts ? 'LIVE' : m.status,
    clock: { period, running, periodEnded, elapsedMs, anchorAt: op.at },
  };
}

function logEvent(ctx: Context, m: Match, op: Op<'event'>): Match {
  const { def } = ctx;
  // It reached the server, but the answer was lost: showing it again would count it twice.
  if (m.events.some((e) => e.opId === op.opId)) return m;
  const replaced = op.replaces && findEvent(m, op.replaces);
  // Nor may a correction of such a correction.
  const isRemoved = replaced
    ? !replaced.voided || replaced.gone
    : m.removed.has(op.replaces?.eventOpId ?? '');
  if (isRemoved) return { ...m, removed: new Set(m.removed).add(op.opId) };
  const side = sideOf(ctx, op.teamId);
  const action = def.actions.find((a) => a.key === op.type);
  if (!isPlayable(m.status) || side === null || !action) return m;
  if ((action.requiresPlayer || action.substitution) && !op.playerId) return m;
  if (action.substitution && !op.secondaryPlayerId) return m;
  if ([op.playerId, op.secondaryPlayerId].some((id) => id != null && !isId(id))) return m;
  if (!isPeriod(def, op.period) || !isMs(op.clockMs)) return m;
  if (op.position === undefined ? action.setsPosition : !isPosition(def, op.position)) return m;
  const event: MatchEvent = {
    opId: op.opId,
    eventId: null,
    seq: m.events.reduce((max, e) => Math.max(max, e.seq), 0) + 1,
    type: op.type,
    side,
    playerId: op.playerId ?? null,
    secondaryPlayerId: op.secondaryPlayerId ?? null,
    position: op.position ?? null,
    period: op.period,
    clockMs: op.clockMs,
    voided: false,
    sent: false,
  };
  return changed({
    ...m,
    status: m.status === 'SCHEDULED' ? 'LIVE' : m.status,
    events: [...m.events, event],
    flags: op.answers === undefined ? m.flags : settleAnswered(m.flags, op.answers, side),
  });
}

const findEvent = (m: Match, { eventId, eventOpId }: EventRef): MatchEvent | undefined =>
  m.events.find((e) => (eventId === undefined ? e.opId === eventOpId : e.eventId === eventId));

function voidEvent(m: Match, op: Op<'void'>): Match {
  // Exactly one of them.
  if ((op.eventId === undefined) === (op.eventOpId === undefined)) return m;
  const target = findEvent(m, op);
  if (!isPlayable(m.status) || !target) return m;
  const change = target.voided ? { gone: true } : { voided: true };
  const events = m.events.map((e) => (e === target ? { ...e, ...change } : e));
  const next = { ...m, events, flags: settleAbout(m.flags, target) };
  return target.voided ? next : changed(next);
}

const otherSide = (side: SideKey): SideKey => (side === 'home' ? 'away' : 'home');

function raiseFlag(ctx: Context, m: Match, op: Op<'flag'>): Match {
  const { side, about, missing, note } = op;
  // It reached the server, but the answer was lost.
  if (m.flags.some((f) => f.opId === op.opId)) return m;
  if (!isPlayable(m.status) || !SIDES.includes(side) || !about === !missing) return m;
  if (note !== undefined && !isNote(note)) return m;
  // There has to be another team that records its side, on another phone.
  if (!(m.twoTeam || ctx.isOfTeam(side)) || m.here.has(otherSide(side))) return m;
  if (missing) {
    const isAction = ctx.def.actions.some((a) => a.key === missing.type);
    if (!isAction || !isPeriod(ctx.def, missing.period) || !isMs(missing.clockMs)) return m;
  }
  const entry = about ? findEvent(m, about) : null;
  if (entry === undefined || entry?.side === side) return m;
  const flags = raise(m.flags, op, entry);
  if (!flags) return m;
  // A confirmed result with an open disagreement would be a contradiction. The record is still
  // the one that the referee signed.
  const isNew = flags.some((f) => f.opId === op.opId && f.outcome === 'open');
  const signOffs = m.signOffs.filter((s) => s.method === 'typed');
  return { ...m, flags, ...(isNew && m.agreed ? { agreed: null, signOffs } : {}) };
}

function withdrawFlag(m: Match, op: Op<'withdrawFlag'>): Match {
  const flags = isPlayable(m.status) ? withdraw(m.flags, op.flagOpId) : null;
  return flags ? { ...m, flags } : m;
}

function sayDone(ctx: Context, m: Match, { side, at }: Op<'done'>): Match {
  if (!SIDES.includes(side) || m.done.has(side)) return m;
  if (!m.twoTeam && !ctx.isOfTeam(side)) return m;
  return { ...m, done: new Map(m.done).set(side, at + ctx.serverAheadMs) };
}

function finish({ def }: Context, m: Match, op: Op<'finish'>): Match {
  if (finishProblem(def, m) !== null) return m;
  // It has this result already, and perhaps the signatures of the teams.
  if (m.twoTeam && isMade(m) && !m.stale && !m.isChanged) return m;
  const { summary } = resultOf(def, m);
  const elapsedMs = elapsedAt(m.clock, op.at);
  return {
    ...m,
    status: 'COMPLETED',
    resultSource: 'EVENTS',
    official: summary ? { home: summary.home.score, away: summary.away.score } : null,
    clock: { ...m.clock, running: false, elapsedMs, anchorAt: op.at },
    signOffs: [],
    agreed: null,
    hash: null,
    ...NOTHING_NEW,
  };
}

/** Whether the server takes this name under a sign-off. Spaces around it don't count. */
export function isSignOffName(name: string): boolean {
  const { length } = name.trim();
  return length > 0 && length <= MAX_NAME && NO_CONTROL_CHARS.test(name);
}

function signOff({ serverAheadMs, referee }: Context, m: Match, op: Op<'signOff'>): Match {
  const name = String(op.name ?? '').trim();
  // The teams sign with their accounts, once the server has everything.
  if (m.twoTeam || m.status !== 'COMPLETED' || !SIGN_OFF_ROLES.includes(op.role)) return m;
  if (!isSignOffName(name)) return m;
  if (m.official?.home !== op.homeScore || m.official.away !== op.awayScore) return m;
  const signed: SignOff = {
    role: op.role,
    method: 'typed',
    name,
    userId: null,
    reason: null,
    appointedName: op.role === 'REFEREE' ? referee : null,
    side: null,
    signedAt: new Date(op.at + serverAheadMs).toISOString(),
  };
  const order = ({ role }: SignOff) => (SIGN_OFF_ROLES as readonly string[]).indexOf(role);
  const signOffs = [...m.signOffs.filter((s) => s.role !== op.role), signed].sort(
    (a, b) => order(a) - order(b),
  );
  return { ...m, signOffs };
}

function apply(ctx: Context, m: Match, op: ScoringOp): Match {
  if (!isBetween(op.at, 0, MAX_PHONE_TIME)) return m;
  switch (op.kind) {
    case 'lineup':
      return setLineup(ctx, m, op);
    case 'clock':
      return setClock(ctx, m, op);
    case 'event':
      return logEvent(ctx, m, op);
    case 'void':
      return voidEvent(m, op);
    case 'flag':
      return raiseFlag(ctx, m, op);
    case 'withdrawFlag':
      return withdrawFlag(m, op);
    case 'done':
      return sayDone(ctx, m, op);
    case 'finish':
      return finish(ctx, m, op);
    case 'signOff':
      return signOff(ctx, m, op);
    default:
      return m;
  }
}

function toLocalEvent(def: SportDefinition, e: MatchEvent, mine: boolean): LocalEvent {
  const { opId, eventId, seq, type, side, playerId, secondaryPlayerId, position, clockMs, sent } =
    e;
  // Events from before phones scored have no period.
  const period = e.period !== null && isPeriod(def, e.period) ? e.period : periodOf(def, clockMs);
  return {
    opId,
    eventId,
    seq,
    type,
    side,
    playerId,
    secondaryPlayerId,
    position,
    period,
    clockMs,
    ...matchMinute(def, { period, clockMs }),
    sent,
    mine,
  };
}

/**
 * The match as it will be once the server has everything: its last state with the pending
 * operations applied in order, by the server's own rules. One that the server would refuse has
 * no effect here either.
 *
 * Pass every pending operation of the match, whoever logged it (`store.pending(fixtureId)`):
 * a goal must not disappear because someone else signed in on the phone. When some of them wait
 * for an admin to reinstate the match, it is shown reinstated: it goes on for the scorer. Pass what the server
 * refused too (`store.problems(fixtureId)`): some of the pending ones may depend on it.
 *
 * With `phone`, what the server would not take from it has no effect either: actions for a side
 * that another phone has or that its user may not record, and changes of a clock that another
 * phone runs. What another user of the phone logged is not judged by the rights of this one.
 */
export function project(
  def: SportDefinition,
  pack: StoredPack,
  pending: readonly ScoringOp[],
  refused: readonly Pick<Problem, 'op' | 'error'>[] = [],
  phone?: ThisPhone,
): LocalMatch {
  const { fixture, state, serverAheadMs, officials } = pack;
  const known = [...pending, ...refused.map((p) => p.op)];
  const lost = phone && withoutEffect(pack, phone, pending, known);
  const counting = lost ? pending.filter((op) => !lost.has(op.opId)) : pending;
  const ctx: Context = {
    def,
    teams: { home: fixture.home.id, away: fixture.away.id },
    serverAheadMs,
    referee: officials.find(({ role }) => role === 'REFEREE')?.name ?? null,
    isOfTeam: (side) => claimKind(pack, side) !== 'neutral',
  };
  // A sign-off alone goes on with nothing.
  const goesOn = isHeld(
    state.status,
    counting.filter((op) => op.kind !== 'signOff'),
  );
  let start: Match = {
    // What an admin's "Reinstate" makes of it.
    status: goesOn ? 'SCHEDULED' : state.status,
    resultSource: state.resultSource,
    official: state.officialScore,
    clock: {
      period: state.period,
      running: state.running,
      periodEnded: state.periodEnded,
      elapsedMs: state.elapsedMs,
      anchorAt: Date.parse(state.anchorAt) - serverAheadMs,
    },
    lineups: state.lineups,
    events: state.events.map((e) => ({
      opId: e.clientId,
      eventId: e.id,
      seq: e.seq,
      type: e.type,
      side: e.teamId === fixture.home.id ? 'home' : 'away',
      playerId: e.playerId,
      secondaryPlayerId: e.secondaryPlayerId,
      position: e.position,
      period: e.period,
      clockMs: e.clockMs,
      voided: e.voided,
      sent: true,
    })),
    signOffs: state.signOffs,
    refereeMustSign: state.refereeMustSign,
    agreed:
      state.verification === 'confirmed' || state.verification === 'league'
        ? state.verification
        : null,
    hash: state.recordHash,
    isChanged: false,
    stale: state.resultStale,
    resultProblem: state.resultProblem,
    flags: [],
    // When the match goes on, nobody has entered everything.
    done: new Map(
      state.seats.flatMap(({ side, doneAt }) =>
        doneAt === null || goesOn ? [] : [[side, Date.parse(doneAt)] as const],
      ),
    ),
    twoTeam: state.twoTeam,
    here: new Set(state.seats.flatMap((s) => (s.deviceId === phone?.deviceId ? [s.side] : []))),
    removed: new Set(refused.flatMap((p) => (p.error === EVENT_REMOVED ? [p.op.opId] : []))),
  };
  start.flags = fromServer(state.flags, start.events);
  const own = new Set(phone?.own.map((op) => op.opId));
  const sidesOf = (op: ScoringOp) => sidesOfOp(pack, op, known);
  // These go with the request, and are given before its operations: see `toCover` in sync.ts.
  const covered = (phone?.sides ?? []).filter(
    (side) =>
      !pack.mySides.includes(side) &&
      !state.seats.some((seat) => seat.side === side) &&
      counting.some((op) => own.has(op.opId) && sidesOf(op).includes(side)),
  );
  start.here = new Set([...start.here, ...covered]);
  if (covered.length > 0 && !start.twoTeam) start = changed({ ...start, twoTeam: true });
  const isElsewhere = (side: SideKey) =>
    state.seats.some((s) => s.side === side && phone && s.deviceId !== phone.deviceId);
  const all = counting.reduce((match, op) => {
    const next = apply(ctx, match, op);
    // A lineup takes no seat.
    if (next === match || op.kind === 'lineup') return next;
    // What the phone has from then on. Whether another user of it is of the team is not known.
    const sides = sidesOf(op);
    // A phone that gets a side from another one has not said that it is done.
    const moved = sides.filter((side) => !match.here.has(side) && isElsewhere(side));
    const isDone = (side: SideKey) => !moved.includes(side) || op.kind === 'done';
    const taken = {
      ...next,
      here: new Set([...next.here, ...sides]),
      done: new Map([...next.done].filter(([side]) => isDone(side))),
    };
    const joins = !next.twoTeam && own.has(op.opId) && sides.some(ctx.isOfTeam);
    // The names typed on one phone agreed to another way of recording.
    return joins ? changed({ ...taken, twoTeam: true }) : taken;
  }, start);
  const m = renewed(all, () => {
    const { summary, error = null } = resultOf(def, all);
    return summary && error === null
      ? { home: summary.home.score, away: summary.away.score }
      : { error: error ?? 'results.invalid' };
  });

  const inputs = m.events.map(toInput);
  const isMine = (side: SideKey) => !phone || recordsHere(pack, phone, side);
  const flagsFor = ({ here, twoTeam }: Match): SideKey | null => {
    const has = (side: SideKey) => here.has(side) || isMine(side);
    const [side, both] = SIDES.filter(has);
    return side && !both && (twoTeam || ctx.isOfTeam(side)) ? side : null;
  };
  return {
    ...shownClock(m, state.clockPhone, phone),
    // The result that an admin typed need not be what the events make.
    score: (m.resultSource === 'MANUAL' && m.official) || liveScore(def, inputs),
    official: m.official,
    lineups: m.lineups,
    onField: onField(def, { lineups: toLineups(m.lineups), events: inputs }),
    timeline: m.events
      .filter((e) => !e.voided)
      .map((e) => toLocalEvent(def, e, isMine(e.side)))
      .sort((a, b) => a.period - b.period || a.clockMs - b.clockMs || a.seq - b.seq),
    summary: isMade(m) ? (resultOf(def, m).summary ?? null) : null,
    problem: finishProblem(def, m),
    signOffs: m.signOffs,
    twoTeam: m.twoTeam,
    done: SIDES.filter((side) => m.done.has(side)),
    record: recordOf(m),
    flags: m.flags.map(({ also: _, ...flag }) => flag),
    flagsFor: phone ? flagsFor(m) : null,
    seats: state.seats,
    clockPhone: state.clockPhone,
  };
}
