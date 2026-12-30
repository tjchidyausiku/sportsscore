import type { FixtureStatus } from '@ss/db';
import { newsUntil, type NotifyJob, type NotifyKind } from '@ss/jobs';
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

type News = Pick<NotifyJob, 'kind' | 'marker'>;

/** The kinds that an operation may cause. The others cause none. */
const CAUSES: Partial<Record<ScoringOp['kind'], readonly NotifyKind[]>> = {
  lineup: ['lineups'],
  clock: ['kickoff', 'periodEnd'],
  event: ['score'],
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

/** What an operation changed that followers may want to know. */
function difference(op: ScoringOp, before: Moment, after: Moment): News[] {
  switch (op.kind) {
    case 'lineup':
      return after.lineups && !before.lineups ? [{ kind: 'lineups', marker: 'once' }] : [];
    case 'clock': {
      if (op.periodEnded) {
        const known = before.periodEnded && before.period === op.period;
        return known ? [] : [{ kind: 'periodEnd', marker: String(op.period) }];
      }
      const started = before.status === 'SCHEDULED' || before.period === 0;
      return op.running && op.period === 1 && started ? [{ kind: 'kickoff', marker: 'once' }] : [];
    }
    case 'event': {
      const changed = after.home !== before.home || after.away !== before.away;
      return changed && after.status === 'LIVE'
        ? [{ kind: 'score', marker: `${after.home}-${after.away}` }]
        : [];
    }
    case 'finish':
      return [{ kind: 'fullTime', marker: 'once' }];
    default:
      return [];
  }
}

/** A correction of the scorer, the minute or the like: the score was announced already. */
async function correctsDetails(tx: TenantTx, fixtureId: string, op: ScoringOp): Promise<boolean> {
  if (op.kind !== 'event' || !op.replaces) return false;
  const { eventId, eventOpId } = op.replaces;
  const event = await tx.matchEvent.findFirst({
    where: { fixtureId, ...(eventId === undefined ? { clientId: eventOpId } : { id: eventId }) },
    select: { type: true, teamId: true },
  });
  return event?.type === op.type && event.teamId === op.teamId;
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
 * the rest when the job runs.
 */
export async function newsOf(
  tx: TenantTx,
  match: { organisationId: string; fixtureId: string },
  op: ScoringOp,
  at: Date,
  apply: () => Promise<void>,
): Promise<NotifyJob[]> {
  const { fixtureId } = match;
  const recent = (CAUSES[op.kind] ?? []).some(
    (kind) => newsUntil({ kind, at: at.toISOString() }) >= Date.now(),
  );
  if (!recent) {
    await apply();
    return [];
  }
  const before = await momentOf(tx, fixtureId, op);
  await apply();
  const after = await momentOf(tx, fixtureId, op);
  if (!before || !after) return [];
  const news = difference(op, before, after);
  if (news.length === 0) return [];
  if (await correctsDetails(tx, fixtureId, op)) return [];
  if (op.kind === 'finish' && (await finishedLongAgo(tx, fixtureId))) return [];
  return news.map((n) => ({ ...match, ...n, at: at.toISOString() }));
}
