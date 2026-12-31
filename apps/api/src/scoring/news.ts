import type { FixtureStatus, MatchEvent } from '@ss/db';
import { eventBehindScore, newsUntil, type NotifyJob, type NotifyKind } from '@ss/jobs';
import type { SportDefinition } from '@ss/sport-engine';
import type { TenantTx } from '../club/common';
import { tellsCorrection } from '../matches/verification';
import type { ScoringOp } from './dto';

/** What of a match can become news. */
interface Moment {
  status: FixtureStatus;
  period: number;
  periodEnded: boolean;
  home: number;
  away: number;
  /** Both teams have a lineup. */
  lineups: boolean;
}

type News = Pick<NotifyJob, 'kind' | 'marker' | 'at'>;

/** The kinds that an operation may cause. The others cause none. */
const CAUSES: Partial<Record<ScoringOp['kind'], readonly NotifyKind[]>> = {
  lineup: ['lineups'],
  clock: ['kickoff', 'periodEnd'],
  event: ['score'],
  void: ['score'],
  finish: ['fullTime'],
};

async function momentOf(tx: TenantTx, fixtureId: string, op: ScoringOp): Promise<Moment | null> {
  const fixture = await tx.fixture.findUnique({
    where: { id: fixtureId },
    select: {
      status: true,
      matchState: {
        select: { period: true, periodEnded: true, homeScore: true, awayScore: true },
      },
    },
  });
  if (!fixture) return null;
  const teams =
    op.kind === 'lineup'
      ? await tx.lineupEntry.findMany({
          where: { fixtureId },
          select: { teamId: true },
          distinct: ['teamId'],
        })
      : [];
  const { status, matchState: state } = fixture;
  return {
    status,
    period: state?.period ?? 0,
    periodEnded: state?.periodEnded ?? false,
    home: state?.homeScore ?? 0,
    away: state?.awayScore ?? 0,
    lineups: teams.length === 2,
  };
}

/** An action as far as the score is concerned: what it is, and whose. */
export type Scored = Pick<MatchEvent, 'type' | 'teamId'>;

/** The points that an action gives its own team, and the other one. */
function pointsOf(sport: SportDefinition, { type }: Scored): [own: number, other: number] {
  const effects = sport.actions.find((a) => a.key === type)?.effects;
  return [effects?.score ?? 0, effects?.opponentScore ?? 0];
}

/** Whether the score is the same with either of these: then correcting one to the other is no news. */
export function sameScore(sport: SportDefinition, a: Scored, b: Scored): boolean {
  const [own, other] = pointsOf(sport, a);
  const points = pointsOf(sport, b);
  if (a.teamId !== b.teamId) points.reverse();
  return own === points[0] && other === points[1];
}

/** The event behind the score that now stands, whichever operation brought that score back. */
async function scoreNews(tx: TenantTx, fixtureId: string, sport: SportDefinition): Promise<News[]> {
  const scoring = sport.actions.filter((a) => a.effects.score || a.effects.opponentScore);
  const events = await tx.matchEvent.findMany({
    where: { fixtureId, voidedAt: null, type: { in: scoring.map((a) => a.key) } },
    select: { seq: true, data: true },
  });
  const origin = eventBehindScore(events)?.origin;
  // One that was logged on the web has no time, and is no live scoring.
  return origin?.at ? [{ kind: 'score', marker: String(origin.seq), at: origin.at }] : [];
}

/** What an operation changed that followers may want to know, but for the score. */
function difference(op: ScoringOp, at: Date, before: Moment, after: Moment): News[] {
  const news = (kind: NotifyKind, marker = 'once', since = at): News[] => [
    { kind, marker, at: since.toISOString() },
  ];
  switch (op.kind) {
    case 'lineup':
      return after.lineups && !before.lineups ? news('lineups') : [];
    case 'clock': {
      if (op.periodEnded) {
        const known = before.periodEnded && before.period === op.period;
        return known ? [] : news('periodEnd', String(op.period));
      }
      const started = before.status === 'SCHEDULED' || before.period === 0;
      // A clock that was started late says how long the match has been going on.
      return op.running && op.period === 1 && started
        ? news('kickoff', 'once', new Date(at.getTime() - op.elapsedMs))
        : [];
    }
    case 'finish':
      return news('fullTime');
    default:
      return [];
  }
}

/** When a phone first finished the match, by the server's clock. */
async function firstFinish(tx: TenantTx, fixtureId: string): Promise<Date | null> {
  const first = await tx.scoringOp.findFirst({
    where: { fixtureId, kind: 'finish', errorKey: null },
    select: { createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  return first?.createdAt ?? null;
}

/** So long ago that finishing the match again only corrects it. */
const isLongAgo = (finishedAt: Date): boolean =>
  newsUntil({ kind: 'fullTime', at: finishedAt.toISOString() }) < Date.now();

/**
 * The score of a finished match has changed with entries that arrived later. That is the same
 * news as a new finish. A match that no phone finished was never announced. Not for a
 * provisional result: see `tellsCorrection`.
 */
export async function correctedNews(
  tx: TenantTx,
  match: { organisationId: string; fixtureId: string },
): Promise<NotifyJob[]> {
  const finishedAt = await firstFinish(tx, match.fixtureId);
  if (!finishedAt || isLongAgo(finishedAt)) return [];
  return [{ ...match, kind: 'fullTime', marker: 'once', at: new Date().toISOString() }];
}

/**
 * What may be announced when a correction ended without its event: `replaced` was removed, and
 * nothing came in its place. If it gave points, the score is that of an earlier event again.
 */
export async function newsWithout(
  tx: TenantTx,
  match: { organisationId: string; fixtureId: string },
  replaced: Scored,
  sport: SportDefinition,
): Promise<NotifyJob[]> {
  if (pointsOf(sport, replaced).every((points) => points === 0)) return [];
  const fixture = await tx.fixture.findUnique({
    where: { id: match.fixtureId },
    select: { status: true },
  });
  if (fixture?.status !== 'LIVE') return [];
  const news = await scoreNews(tx, match.fixtureId, sport);
  return news.filter((n) => newsUntil(n) >= Date.now()).map((n) => ({ ...match, ...n }));
}

/**
 * Runs `apply`, which applies `op` in this transaction, and gives what may be announced
 * once it has committed. `at` is when it happened, by the server's clock: what is too old
 * is left out, so a match that is sent hours later costs nothing here. The worker decides
 * the rest when the job runs, and does not announce again what it has announced. An `op`
 * of null is no news. `replaced` is the event that `op` corrects: it was removed just before,
 * so the score has changed already when it gave points.
 */
export async function newsOf(
  tx: TenantTx,
  match: { organisationId: string; fixtureId: string },
  op: ScoringOp | null,
  replaced: Scored | null,
  at: Date,
  sport: () => Promise<SportDefinition>,
  apply: () => Promise<void>,
): Promise<NotifyJob[]> {
  const { fixtureId } = match;
  const isNews = (n: Pick<News, 'kind' | 'at'>) => newsUntil(n) >= Date.now();
  if (!op || !(CAUSES[op.kind] ?? []).some((kind) => isNews({ kind, at: at.toISOString() }))) {
    await apply();
    return [];
  }
  const before = await momentOf(tx, fixtureId, op);
  const again = op.kind === 'finish' && before?.status === 'COMPLETED';
  const quiet = again && !(await tellsCorrection(tx, fixtureId));
  await apply();
  const after = await momentOf(tx, fixtureId, op);
  if (!before || !after) return [];
  let news: News[];
  if (op.kind === 'event' || op.kind === 'void') {
    const changed = after.home !== before.home || after.away !== before.away;
    if (after.status !== 'LIVE') news = [];
    else if (changed) news = await scoreNews(tx, fixtureId, await sport());
    else news = replaced ? await newsWithout(tx, match, replaced, await sport()) : [];
  } else {
    news = difference(op, at, before, after);
  }
  news = news.filter(isNews);
  if (news.length === 0) return [];
  const finishedAt = op.kind === 'finish' ? await firstFinish(tx, fixtureId) : null;
  if (finishedAt && (quiet || isLongAgo(finishedAt))) return [];
  return news.map((n) => ({ ...match, ...n }));
}
