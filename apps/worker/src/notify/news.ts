import {
  hasPublicSite,
  PUBLIC_FIXTURE,
  PUBLIC_SITE_SELECT,
  tenantScoped,
  type FollowTarget,
  type Prisma,
  type PrismaClient,
  type TenantPrismaClient,
} from '@ss/db';
import { newsUntil, type NotifyJob } from '@ss/jobs';
import { matchMinute, type SportDefinition, type SportRegistry } from '@ss/sport-engine';
import type { MessageMatch } from './message';

/** Something that is still true, still new and still public. */
export interface News {
  /** The client of the match's organisation. */
  db: TenantPrismaClient;
  slug: string;
  match: MessageMatch;
  /** What the message will say has changed when this has: a final score, else the marker. */
  version: string;
  /** What a phone may follow to hear of it. Whether each is public is not checked here. */
  targets: FollowTarget[];
}

const scoreOf = (result: Prisma.JsonValue): number | null => {
  const score = (result as { score?: unknown } | null)?.score;
  return typeof score === 'number' ? score : null;
};

/**
 * Reads the match as it is now. Null when there is nothing (any more) to announce: the
 * job is too old, the match is not public, or what the job says is no longer so.
 */
export async function readNews(
  prisma: PrismaClient,
  registry: SportRegistry,
  job: NotifyJob,
): Promise<News | null> {
  if (Date.now() > newsUntil(job)) return null;
  // Organisation is not a tenant model; its one settings row comes with it.
  const org = await prisma.organisation.findUnique({
    where: { id: job.organisationId },
    select: PUBLIC_SITE_SELECT,
  });
  if (!org || !hasPublicSite(org)) return null;

  const db = tenantScoped(prisma, job.organisationId);
  const fixture = await db.fixture.findFirst({
    where: { AND: [{ id: job.fixtureId }, PUBLIC_FIXTURE] },
    select: {
      status: true,
      homeTeamId: true,
      awayTeamId: true,
      homeResult: true,
      awayResult: true,
      homeTeam: { select: { name: true } },
      awayTeam: { select: { name: true } },
      division: { select: { seasonId: true } },
      matchState: {
        select: { period: true, periodEnded: true, homeScore: true, awayScore: true },
      },
    },
  });
  const season =
    fixture &&
    (await db.season.findUnique({
      where: { id: fixture.division.seasonId },
      select: { competitionId: true, competition: { select: { sport: true } } },
    }));
  const sport = season && registry.get(season.competition.sport);
  if (!fixture || !season || !sport) return null;

  const { status, homeTeamId, awayTeamId, matchState: state } = fixture;
  const live = status === 'LIVE' ? state : null;
  const match: MessageMatch = {
    home: fixture.homeTeam.name,
    away: fixture.awayTeam.name,
    score: { home: state?.homeScore ?? 0, away: state?.awayScore ?? 0 },
    period: state?.period ?? 0,
    periodCount: sport.periods.count,
    scored: null,
  };
  let version = job.marker;
  switch (job.kind) {
    case 'lineups': {
      if (status !== 'SCHEDULED') return null;
      const teams = await db.lineupEntry.findMany({
        where: { fixtureId: job.fixtureId },
        select: { teamId: true },
        distinct: ['teamId'],
      });
      if (teams.length < 2) return null;
      break;
    }
    case 'kickoff':
      if (live?.period !== 1 || live.periodEnded) return null;
      break;
    case 'score':
      if (!live || sport.notify !== 'everyScore') return null;
      if (job.marker !== `${live.homeScore}-${live.awayScore}`) return null;
      match.scored = await lastScored(db, sport, job.fixtureId);
      break;
    case 'periodEnd':
      if (!live?.periodEnded || job.marker !== String(live.period)) return null;
      break;
    case 'fullTime': {
      const [home, away] = [scoreOf(fixture.homeResult), scoreOf(fixture.awayResult)];
      if (status !== 'COMPLETED' || home === null || away === null) return null;
      match.score = { home, away };
      version = `${home}-${away}`;
      break;
    }
  }
  return {
    db,
    slug: org.slug,
    match,
    version,
    targets: [
      { kind: 'TEAM', targetId: homeTeamId },
      { kind: 'TEAM', targetId: awayTeamId },
      { kind: 'COMPETITION', targetId: season.competitionId },
      { kind: 'FIXTURE', targetId: job.fixtureId },
    ],
  };
}

/** The scoring action that was logged last, which is the one that made the score. */
async function lastScored(
  db: TenantPrismaClient,
  sport: SportDefinition,
  fixtureId: string,
): Promise<MessageMatch['scored']> {
  const scoring = sport.actions.filter((a) => a.effects.score || a.effects.opponentScore);
  const event = await db.matchEvent.findFirst({
    where: { fixtureId, voidedAt: null, type: { in: scoring.map((a) => a.key) } },
    select: { type: true, period: true, clockMs: true },
    orderBy: { seq: 'desc' },
  });
  const action = event && scoring.find((a) => a.key === event.type);
  return action ? { labelKey: action.labelKey, minute: matchMinute(sport, event) } : null;
}
