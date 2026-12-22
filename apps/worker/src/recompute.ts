import { Prisma, tenantScoped, type PrismaClient } from '@ss/db';
import type { StandingsJob } from '@ss/jobs';
import {
  BASE_VARIABLES,
  computeStandings,
  sideResultSchema,
  tableConfigSchema,
  validateTableConfig,
  type CompletedMatch,
  type SideResult,
  type SportDefinition,
  type SportRegistry,
  type StandingsTables,
  type TableConfig,
} from '@ss/sport-engine';

/**
 * A recompute that can never succeed on retry-free data (bad stored data or
 * config). Its message carries ids only, never names or scores, so it is safe
 * to log.
 */
export class RecomputeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecomputeError';
  }
}

/** Gives up on the snapshot write after this many lost races (a snapshot created or advanced by another worker). */
const MAX_WRITE_ATTEMPTS = 5;

interface Loaded {
  version: number;
  storedVersion: number | null;
  sport: string;
  tableConfig: unknown;
  teams: { id: string; name: string }[];
  fixtures: {
    id: string;
    homeTeamId: string;
    awayTeamId: string;
    kickoffAt: Date;
    homeResult: Prisma.JsonValue;
    awayResult: Prisma.JsonValue;
  }[];
  adjustments: { teamId: string; column: string; delta: number }[];
}

const zeroSide = (def: SportDefinition): SideResult => {
  const side: Record<string, number> = { score: 0 };
  for (const f of def.sideFields) Object.defineProperty(side, f, { value: 0, enumerable: true });
  return side as SideResult;
};

/**
 * Recomputes one division's table and stores it as the division's snapshot.
 *
 * Everything is read in one RepeatableRead transaction through the tenant-scoped
 * client (so a foreign division id is simply not found), then the table is
 * computed and written after that transaction ends: the write is a
 * version-guarded conditional update/create, which needs no serialisable
 * isolation and so cannot fail with serialisation errors under concurrency.
 *
 * - 'written': the snapshot now holds the table at the division's current version.
 * - 'skipped': the division is gone (or not this organisation's), or the stored
 *   snapshot is already at this version or newer.
 *
 * Throws for data that cannot be computed (unknown sport, invalid table config
 * or stored result), so BullMQ retries and then reports the failure.
 */
export async function recomputeStandings(
  base: PrismaClient,
  registry: SportRegistry,
  job: StandingsJob,
): Promise<'written' | 'skipped'> {
  const { organisationId, divisionId } = job;
  const db = tenantScoped(base, organisationId);

  const loaded = await db.$transaction(
    async (tx): Promise<Loaded | null> => {
      const division = await tx.division.findUnique({
        where: { id: divisionId },
        select: { seasonId: true, resultsVersion: true },
      });
      if (!division) return null;
      const season = await tx.season.findUnique({
        where: { id: division.seasonId },
        select: { competitionId: true, tableConfig: true },
      });
      if (!season) return null;
      const competition = await tx.competition.findUnique({
        where: { id: season.competitionId },
        select: { sport: true },
      });
      if (!competition) return null;
      const snapshot = await tx.standingsSnapshot.findUnique({
        where: { divisionId },
        select: { sourceVersion: true },
      });
      const entries = await tx.divisionEntry.findMany({
        where: { divisionId },
        select: { teamId: true },
      });
      // Archived teams that are entries still appear: no archivedAt filter.
      const teams = await tx.team.findMany({
        where: { id: { in: entries.map((e) => e.teamId) } },
        select: { id: true, name: true },
      });
      const fixtures = await tx.fixture.findMany({
        where: { divisionId, status: 'COMPLETED' },
        select: {
          id: true,
          homeTeamId: true,
          awayTeamId: true,
          kickoffAt: true,
          homeResult: true,
          awayResult: true,
        },
        orderBy: [{ kickoffAt: 'asc' }, { id: 'asc' }],
      });
      const adjustments = await tx.standingAdjustment.findMany({
        where: { divisionId },
        select: { teamId: true, column: true, delta: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return {
        version: division.resultsVersion,
        storedVersion: snapshot?.sourceVersion ?? null,
        sport: competition.sport,
        tableConfig: season.tableConfig,
        teams,
        fixtures,
        adjustments,
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10_000,
      timeout: 30_000,
    },
  );

  if (loaded === null) return 'skipped';
  if (loaded.storedVersion !== null && loaded.storedVersion >= loaded.version) return 'skipped';

  const tables = compute(registry, divisionId, loaded);
  return writeSnapshot(db, organisationId, divisionId, loaded.version, tables);
}

function compute(registry: SportRegistry, divisionId: string, loaded: Loaded): StandingsTables {
  const def = registry.get(loaded.sport);
  if (!def) throw new RecomputeError(`division ${divisionId}: unknown sport`);

  // The season's own table config wins over the sport's default; check it before use.
  const raw = loaded.tableConfig ?? def.table;
  if (!tableConfigSchema.safeParse(raw).success) {
    throw new RecomputeError(`division ${divisionId}: invalid table config`);
  }
  const config = raw as TableConfig;
  try {
    validateTableConfig(config, [
      ...BASE_VARIABLES,
      ...Object.keys(def.matchVariables(zeroSide(def), zeroSide(def))),
    ]);
  } catch {
    throw new RecomputeError(`division ${divisionId}: invalid table config`);
  }

  const sideSchema = sideResultSchema(def);
  const matches: CompletedMatch[] = loaded.fixtures.map((f) => {
    const home = sideSchema.safeParse(f.homeResult);
    const away = sideSchema.safeParse(f.awayResult);
    if (!home.success || !away.success) {
      throw new RecomputeError(`fixture ${f.id}: invalid stored result`);
    }
    return {
      id: f.id,
      homeTeamId: f.homeTeamId,
      awayTeamId: f.awayTeamId,
      kickoffAt: f.kickoffAt.toISOString(),
      home: home.data,
      away: away.data,
    };
  });

  try {
    return computeStandings({
      config,
      variables: def.matchVariables,
      teams: loaded.teams,
      matches,
      adjustments: loaded.adjustments,
    });
  } catch (err) {
    // The engine's messages name ids only.
    const why = err instanceof Error ? err.message : 'unknown error';
    throw new RecomputeError(`division ${divisionId}: compute failed: ${why}`);
  }
}

type ScopedClient = ReturnType<typeof tenantScoped>;

/**
 * Version-guarded write: update only a snapshot that is older than `version`;
 * create when there is none; a lost create race (P2002) goes back to the
 * guarded update. A snapshot at `version` or higher is never touched.
 */
async function writeSnapshot(
  db: ScopedClient,
  organisationId: string,
  divisionId: string,
  version: number,
  tables: StandingsTables,
): Promise<'written' | 'skipped'> {
  const data = {
    sourceVersion: version,
    tables: tables as unknown as Prisma.InputJsonObject,
    computedAt: new Date(),
  };
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const updated = await db.standingsSnapshot.updateMany({
      where: { divisionId, sourceVersion: { lt: version } },
      data,
    });
    if (updated.count > 0) return 'written';
    const existing = await db.standingsSnapshot.findUnique({
      where: { divisionId },
      select: { sourceVersion: true },
    });
    if (existing) {
      if (existing.sourceVersion >= version) return 'skipped'; // already at this version or newer
      continue; // an older snapshot appeared since the update: guard again
    }
    try {
      await db.standingsSnapshot.create({ data: { organisationId, divisionId, ...data } });
      return 'written';
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError) {
        if (err.code === 'P2002') continue; // another worker created it first
        if (err.code === 'P2003') return 'skipped'; // the division was deleted meanwhile
      }
      throw err;
    }
  }
  // Not 'skipped': the snapshot may still be behind, so let BullMQ retry the job.
  throw new RecomputeError(`division ${divisionId}: snapshot write kept racing`);
}
