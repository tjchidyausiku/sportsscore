import type { FixtureStatus } from '@ss/db';
import { eventBehindScore, newsUntil, type NotifyJob, type NotifyKind } from '@ss/jobs';
import type { SportDefinition } from '@ss/sport-engine';
import type { TenantTx } from '../club/common';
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

/** The match was finished so long ago that finishing it again only corrects it. */
async function finishedLongAgo(tx: TenantTx, fixtureId: string): Promise<boolean> {
  const first = await tx.scoringOp.findFirst({
    where: { fixtureId, kind: 'finish', errorKey: null },
    select: { createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  return (
    first !== null &&
    newsUntil({ kind: 'fullTime', at: first.createdAt.toISOString() }) < Date.now()
  );
}

/**
 * Runs `apply`, which applies `op` in this transaction, and gives what may be announced
 * once it has committed. `at` is when it happened, by the server's clock: what is too old
 * is left out, so a match that is sent hours later costs nothing here. The worker decides
 * the rest when the job runs, and does not announce again what it has announced. An `op`
 * of null is no news.
 */
export async function newsOf(
  tx: TenantTx,
  match: { organisationId: string; fixtureId: string },
  op: ScoringOp | null,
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
  await apply();
  const after = await momentOf(tx, fixtureId, op);
  if (!before || !after) return [];
  let news: News[];
  if (op.kind === 'event' || op.kind === 'void') {
    const changed = after.home !== before.home || after.away !== before.away;
    news = changed && after.status === 'LIVE' ? await scoreNews(tx, fixtureId, await sport()) : [];
  } else {
    news = difference(op, at, before, after);
  }
  news = news.filter(isNews);
  if (news.length === 0) return [];
  if (op.kind === 'finish' && (await finishedLongAgo(tx, fixtureId))) return [];
  return news.map((n) => ({ ...match, ...n }));
}
