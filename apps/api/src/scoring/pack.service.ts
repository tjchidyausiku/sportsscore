import { Injectable } from '@nestjs/common';
import { localDateTimeToUtc, localParts } from '@ss/core';
import type { FixtureStatus, ResultSource, SignOffRole } from '@ss/db';
import type { ClubCtx, TenantTx } from '../club/common';
import { compareText, invalid, orgTimezone } from '../competitions/common';
import { addDays, isSupportedDate } from '../competitions/fixture-time';
import {
  readFixtureView,
  readFixtureViews,
  type FixtureView,
} from '../competitions/fixtures.service';
import { divisionOfFixture } from '../matches/common';
import { toEventView, type EventView } from '../matches/events.service';
import { MatchStateService, type Score } from '../matches/match-state.service';
import type { ScoringFixturesQuery } from './dto';

export type ScoringTeam = FixtureView['home'] & { logoUrl: string | null };

export interface ScoringFixture extends FixtureView {
  home: ScoringTeam;
  away: ScoringTeam;
  competitionName: string;
  divisionName: string;
  seasonId: string;
}

/** Never the date of birth: the pack is kept on a phone, and players may be children. */
export interface PackPlayer {
  playerId: string;
  name: string;
  shirtNumber: number | null;
  position: string | null;
}

export interface PackLineupEntry {
  playerId: string;
  starter: boolean;
  shirtNumber: number | null;
  position: string | null;
}

export interface ScoringState {
  /** Rises with every change of the match, but not when only its holder changes. */
  revision: number;
  status: FixtureStatus;
  period: number;
  running: boolean;
  periodEnded: boolean;
  /** Time played in the period up to `anchorAt`. */
  elapsedMs: number;
  serverNow: Date;
  anchorAt: Date;
  homeScore: number;
  awayScore: number;
  resultSource: ResultSource | null;
  /**
   * The score of the result; null while there is none. Actions that arrive after a finish
   * change the score above, but the result only when the match is finished again.
   */
  officialScore: Score | null;
  holder: { deviceId: string; name: string } | null;
  lineups: { home: PackLineupEntry[]; away: PackLineupEntry[] };
  /** Voided ones included, in seq order. */
  events: EventView[];
  signOffs: { role: SignOffRole; name: string; signedAt: Date }[];
}

export interface ScoringPack {
  fixture: ScoringFixture;
  timezone: string;
  squads: { home: PackPlayer[]; away: PackPlayer[] };
  state: ScoringState;
}

const INVALID_DATE = 'fixtures.invalidDate';
const INVALID_RANGE = 'scoring.invalidRange';
const DEFAULT_DAYS = 7;
const MAX_DAYS = 31;

/** One moment of the match: several queries must not mix the states before and after a write. */
const SNAPSHOT = { isolationLevel: 'RepeatableRead' } as const;

/** The name of the user who scores the match, for other scorers to see. */
export async function scorerName(db: TenantTx, userId: string | null): Promise<string> {
  if (userId === null) return '';
  const user = await db.user.findUnique({ where: { id: userId }, select: { displayName: true } });
  return user?.displayName ?? '';
}

/** The score of a stored result; null when there is none. */
export function scoreOfResult(home: unknown, away: unknown): Score | null {
  const [h, a] = [home, away] as ({ score: number } | null)[];
  return h && a ? { home: h.score, away: a.score } : null;
}

@Injectable()
export class PackService {
  constructor(private readonly states: MatchStateService) {}

  /** The fixtures that kick off from the day `from` to the day `to`, both included. */
  async fixtures(ctx: ClubCtx, query: ScoringFixturesQuery): Promise<ScoringFixture[]> {
    const timeZone = await orgTimezone(ctx);
    if ([query.from, query.to].some((d) => d !== undefined && !isSupportedDate(d))) {
      throw invalid(INVALID_DATE);
    }
    const from = query.from ?? localParts(new Date(), timeZone).date;
    const to = query.to ?? addDays(from, DEFAULT_DAYS);
    if (to < from || to > addDays(from, MAX_DAYS)) throw invalid(INVALID_RANGE);
    const views = await readFixtureViews(ctx.db, {
      kickoffAt: {
        gte: localDateTimeToUtc(from, '00:00', timeZone),
        lt: localDateTimeToUtc(addDays(to, 1), '00:00', timeZone),
      },
    });
    return this.withNames(ctx.db, views);
  }

  /** All that a phone needs to score the match without a connection. */
  async pack(ctx: ClubCtx, fixtureId: string): Promise<ScoringPack> {
    await divisionOfFixture(ctx.db, fixtureId);
    const timezone = await orgTimezone(ctx);
    return ctx.db.$transaction(async (tx) => {
      const [fixture] = await this.withNames(tx, [await readFixtureView(tx, fixtureId)]);
      const state = await this.readState(tx, fixtureId);
      const { seasonId, home, away } = fixture as ScoringFixture;
      return {
        fixture: fixture as ScoringFixture,
        timezone,
        squads: {
          home: await this.players(tx, seasonId, home.id, state.lineups.home, state.events),
          away: await this.players(tx, seasonId, away.id, state.lineups.away, state.events),
        },
        state,
      };
    }, SNAPSHOT);
  }

  state(ctx: ClubCtx, fixtureId: string): Promise<ScoringState> {
    return ctx.db.$transaction((tx) => this.readState(tx, fixtureId), SNAPSHOT);
  }

  private async withNames(db: TenantTx, views: FixtureView[]): Promise<ScoringFixture[]> {
    const divisions = await db.division.findMany({
      where: { id: { in: [...new Set(views.map((v) => v.divisionId))] } },
      select: { id: true, name: true, seasonId: true },
    });
    const seasons = await db.season.findMany({
      where: { id: { in: [...new Set(divisions.map((d) => d.seasonId))] } },
      select: { id: true, competition: { select: { name: true } } },
    });
    const teams = await db.team.findMany({
      where: { id: { in: [...new Set(views.flatMap((v) => [v.home.id, v.away.id]))] } },
      select: { id: true, logoUrl: true },
    });
    const logoUrl = new Map(teams.map((team) => [team.id, team.logoUrl]));
    const withCrest = (team: FixtureView['home']): ScoringTeam => ({
      ...team,
      logoUrl: logoUrl.get(team.id) ?? null,
    });
    const competitionName = new Map(seasons.map((s) => [s.id, s.competition.name]));
    const divisionById = new Map(divisions.map((d) => [d.id, d]));
    // A fixture deleted between the queries has no division any more.
    return views.flatMap((view) => {
      const division = divisionById.get(view.divisionId);
      const name = division && competitionName.get(division.seasonId);
      if (!division || name === undefined) return [];
      return [
        {
          ...view,
          home: withCrest(view.home),
          away: withCrest(view.away),
          competitionName: name,
          divisionName: division.name,
          seasonId: division.seasonId,
        },
      ];
    });
  }

  /**
   * The team's squad, by shirt number, and then everyone else the match already
   * names for the team: a lineup may hold players who are not in the squad.
   */
  private async players(
    tx: TenantTx,
    seasonId: string,
    teamId: string,
    lineup: readonly PackLineupEntry[],
    events: readonly EventView[],
  ): Promise<PackPlayer[]> {
    const members = await tx.squadMember.findMany({
      where: { seasonId, teamId },
      select: { playerId: true, shirtNumber: true, position: true },
    });
    const inMatch = new Set([
      ...lineup.map((e) => e.playerId),
      ...events
        .filter((e) => e.teamId === teamId)
        .flatMap((e) => [e.playerId, e.secondaryPlayerId])
        .filter((id): id is string => id !== null),
    ]);
    const known = new Map<string, Omit<PackPlayer, 'name'>>();
    for (const e of lineup) {
      known.set(e.playerId, {
        playerId: e.playerId,
        shirtNumber: e.shirtNumber,
        position: e.position,
      });
    }
    for (const m of members) known.set(m.playerId, m);
    const rows = await tx.player.findMany({
      where: { id: { in: [...new Set([...known.keys(), ...inMatch])] } },
      select: { id: true, firstName: true, lastName: true, displayName: true, archivedAt: true },
    });
    return rows
      .filter((p) => p.archivedAt === null || inMatch.has(p.id))
      .map((p) => ({
        playerId: p.id,
        name: p.displayName || `${p.firstName} ${p.lastName}`,
        shirtNumber: known.get(p.id)?.shirtNumber ?? null,
        position: known.get(p.id)?.position ?? null,
      }))
      .sort(
        (a, b) =>
          (a.shirtNumber ?? Infinity) - (b.shirtNumber ?? Infinity) ||
          compareText(a.name, b.name) ||
          compareText(a.playerId, b.playerId),
      );
  }

  private async readState(tx: TenantTx, fixtureId: string): Promise<ScoringState> {
    const fixture = await readFixtureView(tx, fixtureId);
    const state = await tx.matchState.findUnique({ where: { fixtureId } });
    // Matches scored before states were kept have events, but no state until their next change.
    const score = state
      ? { home: state.homeScore, away: state.awayScore }
      : await this.states.liveScoreOf(tx, fixtureId);
    const lineups = await tx.lineupEntry.findMany({
      where: { fixtureId },
      orderBy: [{ starter: 'desc' }, { shirtNumber: 'asc' }, { playerId: 'asc' }],
    });
    const events = await tx.matchEvent.findMany({ where: { fixtureId }, orderBy: { seq: 'asc' } });
    const signOffs = await tx.matchSignOff.findMany({
      where: { fixtureId },
      select: { role: true, name: true, signedAt: true },
      orderBy: { role: 'asc' },
    });
    const holder =
      state?.deviceId == null
        ? null
        : { deviceId: state.deviceId, name: await scorerName(tx, state.scorerUserId) };
    const lineupOf = (teamId: string): PackLineupEntry[] =>
      lineups
        .filter((e) => e.teamId === teamId)
        .map(({ playerId, starter, shirtNumber, position }) => ({
          playerId,
          starter,
          shirtNumber,
          position,
        }));
    const serverNow = new Date();
    return {
      revision: state?.revision ?? 0,
      status: fixture.status,
      period: state?.period ?? 0,
      running: state?.running ?? false,
      periodEnded: state?.periodEnded ?? false,
      elapsedMs: state?.elapsedMs ?? 0,
      serverNow,
      anchorAt: state?.anchorAt ?? serverNow,
      homeScore: score.home,
      awayScore: score.away,
      resultSource: fixture.resultSource,
      officialScore: scoreOfResult(fixture.homeResult, fixture.awayResult),
      holder,
      lineups: { home: lineupOf(fixture.home.id), away: lineupOf(fixture.away.id) },
      events: events.map(toEventView),
      signOffs,
    };
  }
}
