import { createHmac, hkdfSync, randomInt } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MATCH_CODE_ALPHABET, MATCH_CODE_LENGTH, parseMatchCode } from '@ss/core';
import { audit, isId, notFound, prismaCode, type ClubCtx, type TenantTx } from '../club/common';
import { FIXTURE_NOT_FOUND, invalid, lockFixture } from '../competitions/common';
import { CONFIG, type AppConfig } from '../config';
import { readFixtureViews } from '../competitions/fixtures.service';
import { TEAM_NOT_IN_FIXTURE } from '../matches/common';
import { lockMembers } from '../orgs/members.service';
import { FORBIDDEN } from '../orgs/org-access.guard';
import { codeAccessOf, mayActFor } from '../orgs/team-access';
import { PrismaService } from '../prisma.service';
import { closesAt, stillOpen } from './grants';
import { PackService, type ScoringFixture } from './pack.service';
import { rightsOf, sideOf, sidesOf } from './seats';

const BAD_CODE = 'scoring.badCode';
const CODE_TOO_LATE = 'scoring.codeTooLate';
const OTHER_TEAM = 'scoring.otherTeam';

/** The code itself is only in this answer: the server keeps its hash. */
export interface MatchCode {
  /** Eight characters, without a hyphen. */
  code: string;
  expiresAt: Date;
}

/** The code of one team of a match, for those who may make it. */
export interface MatchCodeStatus {
  teamId: string;
  hasCode: boolean;
  /** How many people have joined for the team, with this code or an earlier one. */
  joined: number;
  /** When a code of this match stops working, and what it gave. It moves with the kickoff. */
  expiresAt: Date;
}

export interface JoinResult {
  orgId: string;
  fixtureId: string;
  teamId: string;
}

export interface JoinedMatch {
  org: { id: string; name: string; timezone: string };
  teamId: string;
  fixture: ScoringFixture;
}

/** `randomInt` favours no character. */
const newCode = (): string =>
  Array.from(
    { length: MATCH_CODE_LENGTH },
    () => MATCH_CODE_ALPHABET[randomInt(MATCH_CODE_ALPHABET.length)],
  ).join('');

/** Whatever is wrong with a code, the answer is this one: it must not tell guesses apart. */
const badCode = () => new NotFoundException({ message: BAD_CODE });

/** The code in a request; null for a body of any other form than `{ code }`. */
function codeIn(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Object.keys(body).join() !== 'code') return null;
  const { code } = body as { code?: unknown };
  return typeof code === 'string' && code.length <= 64 ? parseMatchCode(code) : null;
}

/**
 * Match codes: they let somebody without a role here record for one team in one match. Making,
 * cancelling and using one all take the organisation's lock (`lockMembers`), as a role or link
 * may be removed at the same moment, and then the fixture's, as recording does.
 */
@Injectable()
export class JoinService {
  /** Codes are few enough to try them all: with it, nobody can who has only the database. */
  private readonly key: Buffer;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly packs: PackService,
  ) {
    const label = 'sports-score match code';
    this.key = Buffer.from(hkdfSync('sha256', config.JWT_ACCESS_SECRET, '', label, 32));
  }

  private hashOf(code: string): string {
    return createHmac('sha256', this.key).update(code).digest('hex');
  }

  /** Both teams for an admin; for a team manager the linked ones. */
  async codes({ db, userId }: ClubCtx, fixtureId: string): Promise<MatchCodeStatus[]> {
    const access = await codeAccessOf(db, userId);
    const { teams, kickoffAt } = await this.matchOf(db, fixtureId);
    const mine = teams.filter((teamId) => mayActFor(access, teamId));
    if (mine.length === 0) throw new ForbiddenException(FORBIDDEN);
    const codes = await db.matchJoinCode.findMany({ where: { fixtureId } });
    const grants = await db.matchGrant.findMany({ where: { fixtureId } });
    return mine.map((teamId) => ({
      teamId,
      hasCode: codes.some((code) => code.teamId === teamId),
      joined: grants.filter((grant) => grant.teamId === teamId).length,
      expiresAt: closesAt(kickoffAt),
    }));
  }

  /** Takes the place of the team's earlier code. Whoever has joined stays in. */
  create(ctx: ClubCtx, fixtureId: string, teamId: string): Promise<MatchCode> {
    return this.ofTeam(ctx, fixtureId, teamId, async (tx, kickoffAt) => {
      const expiresAt = closesAt(kickoffAt);
      if (expiresAt.getTime() <= Date.now()) {
        throw new ConflictException({ message: CODE_TOO_LATE });
      }
      const code = newCode();
      const codeHash = this.hashOf(code);
      const maker = { codeHash, createdById: ctx.userId };
      await tx.matchJoinCode.upsert({
        where: { fixtureId_teamId: { fixtureId, teamId } },
        create: { organisationId: ctx.orgId, fixtureId, teamId, ...maker },
        update: maker,
      });
      await audit(tx, ctx, 'matchCode.create', 'Fixture', fixtureId, { teamId });
      return { code, expiresAt };
    });
  }

  /** Ends the code and every access for this team in this match, whichever code gave it. */
  cancel(ctx: ClubCtx, fixtureId: string, teamId: string): Promise<void> {
    return this.ofTeam(ctx, fixtureId, teamId, async (tx) => {
      const codes = await tx.matchJoinCode.deleteMany({ where: { fixtureId, teamId } });
      const grants = await tx.matchGrant.deleteMany({ where: { fixtureId, teamId } });
      if (codes.count + grants.count === 0) return;
      await audit(tx, ctx, 'matchCode.cancel', 'Fixture', fixtureId, { teamId });
    });
  }

  /**
   * Lets the user record for the team of the code. The code is all that says which organisation
   * this is about, so it is looked up on the unscoped client, by its hash and for these ids
   * only. Everything after that is on the organisation's own.
   */
  async join(userId: string, body: unknown): Promise<JoinResult> {
    const code = codeIn(body);
    if (code === null) throw badCode();
    const codeHash = this.hashOf(code);
    const found = await this.prisma.matchJoinCode.findFirst({
      where: { codeHash, fixture: stillOpen() },
      select: { organisationId: true, fixtureId: true },
    });
    if (!found) throw badCode();
    const { organisationId: orgId, fixtureId } = found;
    const db = this.prisma.forOrg(orgId);
    return db.$transaction(async (tx) => {
      try {
        await lockMembers(tx, orgId);
        await lockFixture(tx, fixtureId);
      } catch (err) {
        // Deleted in this moment.
        const isGone = err instanceof NotFoundException || prismaCode(err) === 'P2025';
        throw isGone ? badCode() : err;
      }
      // Again under the lock: it may have been cancelled, or the match moved.
      const valid = await tx.matchJoinCode.findFirst({
        where: { codeHash, fixtureId, fixture: stillOpen() },
        select: { teamId: true },
      });
      if (!valid) throw badCode();
      const { teamId } = valid;
      const { teams, divisionId } = await this.matchOf(tx, fixtureId);
      const [home, away] = teams;
      const match = { fixtureId, divisionId, teams: { home, away } };
      const side = sideOf(match, teamId);
      if (!side) throw badCode();
      const result = { orgId, fixtureId, teamId };
      const own = sidesOf(await rightsOf(tx, userId, match));
      if (own.includes(side)) return result;
      // One person must not hold the signatures of both teams.
      if (own.length > 0) throw new ConflictException({ message: OTHER_TEAM });
      await tx.matchGrant.create({ data: { organisationId: orgId, fixtureId, teamId, userId } });
      const ctx = { db, orgId, userId, roles: [] };
      await audit(tx, ctx, 'matchCode.join', 'Fixture', fixtureId, { teamId });
      return result;
    });
  }

  /**
   * The matches that the user has joined and that are still open, in kickoff order. They span
   * organisations: which ones is asked on the unscoped client, only for this user, and the
   * matches are read with each organisation's own.
   */
  async joined(userId: string): Promise<JoinedMatch[]> {
    const grants = await this.prisma.matchGrant.findMany({
      where: { userId, fixture: stillOpen() },
      select: {
        fixtureId: true,
        teamId: true,
        organisation: {
          select: { id: true, name: true, country: { select: { timezone: true } } },
        },
      },
    });
    const teamOf = new Map(grants.map((grant) => [grant.fixtureId, grant.teamId]));
    const orgs = new Map(grants.map(({ organisation }) => [organisation.id, organisation]));
    const matches: JoinedMatch[] = [];
    for (const { id, name, country } of orgs.values()) {
      const db = this.prisma.forOrg(id);
      const views = await readFixtureViews(db, { id: { in: [...teamOf.keys()] } });
      for (const fixture of await this.packs.withNames(db, views)) {
        const teamId = teamOf.get(fixture.id) as string;
        matches.push({ org: { id, name, timezone: country.timezone }, teamId, fixture });
      }
    }
    return matches.sort((a, b) => a.fixture.kickoffAt.getTime() - b.fixture.kickoffAt.getTime());
  }

  /**
   * `work` under the organisation's and the fixture's lock, for somebody who may let others in
   * for the team.
   */
  private ofTeam<T>(
    { db, orgId, userId }: ClubCtx,
    fixtureId: string,
    teamId: string,
    work: (tx: TenantTx, kickoffAt: Date) => Promise<T>,
  ): Promise<T> {
    return db.$transaction(async (tx) => {
      await lockMembers(tx, orgId);
      await lockFixture(tx, fixtureId);
      if (!mayActFor(await codeAccessOf(tx, userId), teamId)) {
        throw new ForbiddenException(FORBIDDEN);
      }
      const { teams, kickoffAt } = await this.matchOf(tx, fixtureId);
      if (!teams.includes(teamId)) throw invalid(TEAM_NOT_IN_FIXTURE);
      return work(tx, kickoffAt);
    });
  }

  private async matchOf(db: TenantTx, fixtureId: string) {
    const fixture = isId(fixtureId)
      ? await db.fixture.findUnique({
          where: { id: fixtureId },
          select: { homeTeamId: true, awayTeamId: true, divisionId: true, kickoffAt: true },
        })
      : null;
    if (!fixture) throw notFound(FIXTURE_NOT_FOUND);
    const { homeTeamId, awayTeamId, divisionId, kickoffAt } = fixture;
    return { teams: [homeTeamId, awayTeamId] as const, divisionId, kickoffAt };
  }
}
