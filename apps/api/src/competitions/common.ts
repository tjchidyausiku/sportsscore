import { BadRequestException } from '@nestjs/common';
import { isId, notFound, type ClubCtx, type TenantTx } from '../club/common';

export const COMPETITION_NOT_FOUND = 'competitions.notFound';
export const SEASON_NOT_FOUND = 'seasons.notFound';
export const DIVISION_NOT_FOUND = 'divisions.notFound';
export const FIXTURE_NOT_FOUND = 'fixtures.notFound';
export const TEAM_NOT_FOUND = 'teams.notFound';
export const PLAYER_NOT_FOUND = 'players.notFound';
export const VENUE_NOT_FOUND = 'venues.notFound';

/** Code-unit order: the same on every machine, whatever the locale. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Updates the Division row first, which takes its row lock until the transaction
 * ends. Generation, entry replacement and fixture creation all do this before
 * they check anything, so they run one after another per division and each
 * check sees the previous one's committed result. 404 when there is no such
 * division in this org.
 */
export async function lockDivision(tx: TenantTx, divisionId: string): Promise<void> {
  if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
  const touched = await tx.division.updateMany({
    where: { id: divisionId },
    data: { updatedAt: new Date() },
  });
  if (touched.count === 0) throw notFound(DIVISION_NOT_FOUND);
}

/**
 * Lock several divisions in one fixed order (by id), so two transactions that
 * need the same divisions can never wait on each other. 404 when any is missing.
 */
export async function lockDivisions(tx: TenantTx, divisionIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(divisionIds)].sort(compareText)) await lockDivision(tx, id);
}

/**
 * Updates the Fixture row, taking its row lock until the transaction ends. Take it
 * before reading a fixture you are about to change, and only after the division
 * locks (Division rows by id, then the Fixture row, then writes). 404 when missing.
 */
export async function lockFixture(tx: TenantTx, fixtureId: string): Promise<void> {
  if (!isId(fixtureId)) throw notFound(FIXTURE_NOT_FOUND);
  const touched = await tx.fixture.updateMany({
    where: { id: fixtureId },
    data: { updatedAt: new Date() },
  });
  if (touched.count === 0) throw notFound(FIXTURE_NOT_FOUND);
}

/** Same for a season (squads). */
export async function lockSeason(tx: TenantTx, seasonId: string): Promise<void> {
  if (!isId(seasonId)) throw notFound(SEASON_NOT_FOUND);
  const touched = await tx.season.updateMany({
    where: { id: seasonId },
    data: { updatedAt: new Date() },
  });
  if (touched.count === 0) throw notFound(SEASON_NOT_FOUND);
}

/** The sport key of a season's competition (one level per query, as the scoped client requires). */
export async function sportOfSeason(db: TenantTx, seasonId: string): Promise<string> {
  if (!isId(seasonId)) throw notFound(SEASON_NOT_FOUND);
  const season = await db.season.findUnique({
    where: { id: seasonId },
    select: { competition: { select: { sport: true } } },
  });
  if (!season) throw notFound(SEASON_NOT_FOUND);
  return season.competition.sport;
}

export async function sportOfDivision(db: TenantTx, divisionId: string): Promise<string> {
  if (!isId(divisionId)) throw notFound(DIVISION_NOT_FOUND);
  const division = await db.division.findUnique({
    where: { id: divisionId },
    select: { seasonId: true },
  });
  if (!division) throw notFound(DIVISION_NOT_FOUND);
  return sportOfSeason(db, division.seasonId);
}

/** The IANA time zone of the org's country (ZW = Africa/Harare). */
export async function orgTimezone(ctx: ClubCtx): Promise<string> {
  const org = await ctx.db.organisation.findUniqueOrThrow({
    where: { id: ctx.orgId },
    select: { country: { select: { timezone: true } } },
  });
  return org.country.timezone;
}

/** A venue must exist in this org (relation writes are refused, so the scalar id is checked by hand). */
export async function requireVenue(db: TenantTx, venueId: string): Promise<void> {
  if (!isId(venueId)) throw notFound(VENUE_NOT_FOUND);
  const venue = await db.venue.findUnique({ where: { id: venueId }, select: { id: true } });
  if (!venue) throw notFound(VENUE_NOT_FOUND);
}

export function invalid(key: string): BadRequestException {
  return new BadRequestException({ message: key });
}

/** `YYYY-MM-DD` as the UTC midnight Prisma stores in a `@db.Date` column. */
export function toDateOnly(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function fromDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
