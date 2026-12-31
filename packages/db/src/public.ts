import { validateSlug } from '@ss/core';
import { FollowKind, type Fixture, type Prisma } from '@prisma/client';
import type { TenantPrismaClient } from './index';

/*
 * What of an organisation the public may see: the one place that says it, for the
 * public API, the follows of a phone and the notifications of the worker.
 * See docs/architecture/tenancy.md, "Public routes".
 */

/** What `hasPublicSite` needs of an organisation. */
export const PUBLIC_SITE_SELECT = {
  slug: true,
  siteSettings: { select: { publishedAt: true } },
} as const satisfies Prisma.OrganisationSelect;

/**
 * Whether an organisation has a public site: it is published, and its slug is not
 * reserved (the organisation can be older than the reservation).
 */
export function hasPublicSite(
  org: Prisma.OrganisationGetPayload<{ select: typeof PUBLIC_SITE_SELECT }>,
): boolean {
  return Boolean(org.siteSettings?.publishedAt) && validateSlug(org.slug) === 'ok';
}

/** Fixtures whose competition is not archived. */
export const PUBLIC_FIXTURE = {
  division: { season: { competition: { archivedAt: null } } },
} as const satisfies Prisma.FixtureWhereInput;

/** Entries that make a team public: its competition and the team itself are not archived. */
export const PUBLIC_ENTRY = {
  division: { season: { competition: { archivedAt: null } } },
  team: { archivedAt: null },
} as const satisfies Prisma.DivisionEntryWhereInput;

/** What the public hears of how far a result is agreed to: see `publicVerification`. */
export type PublicVerification = 'provisional' | 'confirmed';

/**
 * The one place that turns what is stored into what the public sees. That it was the league
 * that confirmed a result is not said. A result that nobody has to confirm, one of a match that
 * is not over, and a value that this does not know, have no word.
 */
export function publicVerification({
  status,
  verification,
}: Pick<Fixture, 'status' | 'verification'>): PublicVerification | null {
  if (status !== 'COMPLETED') return null;
  switch (verification) {
    case 'provisional':
      return 'provisional';
    case 'confirmed':
    case 'league':
      return 'confirmed';
    default:
      return null;
  }
}

/** Finished matches that count in a table with a result that is still to be confirmed. */
export const PROVISIONAL_FIXTURE = {
  status: 'COMPLETED',
  verification: 'provisional',
} as const satisfies Prisma.FixtureWhereInput;

const VISIBLE: Record<FollowKind, (db: TenantPrismaClient, ids: string[]) => Promise<string[]>> = {
  TEAM: async (db, ids) =>
    (
      await db.divisionEntry.findMany({
        where: { ...PUBLIC_ENTRY, teamId: { in: ids } },
        select: { teamId: true },
        distinct: ['teamId'],
      })
    ).map((e) => e.teamId),
  COMPETITION: async (db, ids) =>
    (
      await db.competition.findMany({
        where: { id: { in: ids }, archivedAt: null },
        select: { id: true },
      })
    ).map((c) => c.id),
  FIXTURE: async (db, ids) =>
    (
      await db.fixture.findMany({
        where: { AND: [{ id: { in: ids } }, PUBLIC_FIXTURE] },
        select: { id: true },
      })
    ).map((f) => f.id),
};

/** Something a phone can follow. */
export interface FollowTarget {
  kind: FollowKind;
  targetId: string;
}

/**
 * Of the targets, those that the public site of `db`'s organisation shows, each once.
 * Ask it only about an organisation that has a public site.
 */
export async function visibleTargets(
  db: TenantPrismaClient,
  targets: readonly FollowTarget[],
): Promise<FollowTarget[]> {
  const byKind = await Promise.all(
    Object.values(FollowKind).map(async (kind) => {
      const ids = targets.filter((t) => t.kind === kind).map((t) => t.targetId);
      if (ids.length === 0) return [];
      return (await VISIBLE[kind](db, ids)).map((targetId) => ({ kind, targetId }));
    }),
  );
  return byKind.flat();
}
