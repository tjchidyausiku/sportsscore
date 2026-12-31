import { Injectable } from '@nestjs/common';
import { localDateTimeToUtc, localParts } from '@ss/core';
import type {
  FixtureStatus,
  OfficialRole,
  ResultSource,
  SeatKind,
  SignOffMethod,
  SignOffRole,
  Verification,
} from '@ss/db';
import type { ClubCtx, TenantTx } from '../club/common';
import { compareText, invalid, orgTimezone } from '../competitions/common';
import { addDays, isSupportedDate } from '../competitions/fixture-time';
import {
  readFixtureView,
  readFixtureViews,
  type FixtureView,
} from '../competitions/fixtures.service';
import { toEventView, type EventView } from '../matches/events.service';
import { isStale, MatchStateService, type Score } from '../matches/match-state.service';
import { ResultRenewalService } from '../matches/result-renewal.service';
import { ResultsService } from '../matches/results.service';
import { needsReferee } from '../matches/verification';
import { readAppointments } from '../officials/appointments.service';
import { teamAccessOf } from '../orgs/team-access';
import type { ScoringFixturesQuery } from './dto';
import { readFlags, type MatchFlag } from './flags.service';
import { hashOfMatch } from './record';
import { openMatch, scorerName, SIDES, sidesOf, teamSidesOf, type SideKey } from './seats';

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

/** The phone that records one side. A side keeps its seat when the match is over. */
export interface Seat {
  side: SideKey;
  deviceId: string;
  /** Of its user. It may be empty. */
  name: string;
  /** team: linked to it. neutral: admin or league scorer. covering: stands in for it. */
  kind: SeatKind;
  doneAt: Date | null;
}

/** Somebody's agreement to the match. Only for those who may read the scoring state. */
export interface SignOff {
  role: SignOffRole;
  /** typed: a name on a phone. account: the team, by its own account. league: an admin. */
  method: SignOffMethod;
  /** As it was then. It may be empty. */
  name: string;
  /**
   * Of the referee in a match of two teams: on whose phone the name was typed. Null for a name
   * typed on the one phone of a match, and when the account is gone.
   */
  userId: string | null;
  /** Why an admin confirmed the result. */
  reason: string | null;
  /** Of the referee: who was appointed then. Another name than that is a stand-in's. */
  appointedName: string | null;
  /** Of the referee: the team on whose phone it was typed. Null for a league scorer's. */
  side: SideKey | null;
  signedAt: Date;
}

export interface ScoringState {
  /** Rises with every change of the match, also when another phone takes a side or the clock. */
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
   * change the score above. The result follows by itself in a match of two teams, and
   * otherwise when the match is finished again.
   */
  officialScore: Score | null;
  /**
   * The entries have changed since the result was made from them. In a match of one phone it is
   * said only while the result waits for the referee, and only when they make another one: then
   * the match has to be finished again.
   */
  resultStale: boolean;
  /** Why they make no valid result: an i18n key. The one before them stays. */
  resultProblem: string | null;
  /** What both teams sign: see `record.ts`. Null while there is nothing to sign. */
  recordHash: string | null;
  /** How far the result is agreed to. */
  verification: Verification | null;
  /**
   * The referee has to sign, before the teams do. As the competition says, until the match has
   * its result. A result that an admin typed needs nobody.
   */
  refereeMustSign: boolean;
  seats: Seat[];
  /** The phone that runs the clock. */
  clockPhone: { deviceId: string; name: string } | null;
  /** Someone has recorded a side for its team, or covered for it. It stays true. */
  twoTeam: boolean;
  lineups: { home: PackLineupEntry[]; away: PackLineupEntry[] };
  /** Voided ones included, in seq order. */
  events: EventView[];
  signOffs: SignOff[];
  /** Where the teams disagree, settled ones included. */
  flags: MatchFlag[];
}

export interface ScoringPack {
  fixture: ScoringFixture;
  timezone: string;
  /**
   * The full squad only of a side that the user may record or covers. Of the other one, the
   * players whom the match already names.
   */
  squads: { home: PackPlayer[]; away: PackPlayer[] };
  /** The sides that the user may record without covering. */
  mySides: SideKey[];
  /** Those of a team that the user is linked to: it gets its side back from whoever covers. */
  teamSides: SideKey[];
  /** An admin or a neutral scorer, who may act for every team, and type the sign-offs. */
  everyTeam: boolean;
  /** The user got in with a match code, and has nothing else here. */
  byCode: boolean;
  /** For somebody who does not belong to it. */
  orgName: string;
  /** Who was appointed, by name only, the referee first. */
  officials: { role: OfficialRole; name: string }[];
  state: ScoringState;
}

const INVALID_DATE = 'fixtures.invalidDate';
const INVALID_RANGE = 'scoring.invalidRange';
const DEFAULT_DAYS = 7;
const MAX_DAYS = 31;

/** One moment of the match: several queries must not mix the states before and after a write. */
const SNAPSHOT = { isolationLevel: 'RepeatableRead' } as const;

/** The score of a stored result; null when there is none. */
export function scoreOfResult(home: unknown, away: unknown): Score | null {
  const [h, a] = [home, away] as ({ score: number } | null)[];
  return h && a ? { home: h.score, away: a.score } : null;
}

@Injectable()
export class PackService {
  constructor(
    private readonly states: MatchStateService,
    private readonly renewal: ResultRenewalService,
    private readonly results: ResultsService,
  ) {}

  /**
   * The fixtures that kick off from the day `from` to the day `to`, both included, and that
   * the caller may record a side of.
   */
  async fixtures(ctx: ClubCtx, query: ScoringFixturesQuery): Promise<ScoringFixture[]> {
    const timeZone = await orgTimezone(ctx);
    if ([query.from, query.to].some((d) => d !== undefined && !isSupportedDate(d))) {
      throw invalid(INVALID_DATE);
    }
    const from = query.from ?? localParts(new Date(), timeZone).date;
    const to = query.to ?? addDays(from, DEFAULT_DAYS);
    if (to < from || to > addDays(from, MAX_DAYS)) throw invalid(INVALID_RANGE);
    const access = await teamAccessOf(ctx.db, ctx.userId, ctx.roles);
    const own = access.all ? null : { in: [...access.teamIds] };
    const views = await readFixtureViews(ctx.db, {
      ...(own ? { OR: [{ homeTeamId: own }, { awayTeamId: own }] } : {}),
      kickoffAt: {
        gte: localDateTimeToUtc(from, '00:00', timeZone),
        lt: localDateTimeToUtc(addDays(to, 1), '00:00', timeZone),
      },
    });
    return this.withNames(ctx.db, views);
  }

  /** All that a phone needs to score the match without a connection. */
  async pack(ctx: ClubCtx, fixtureId: string): Promise<ScoringPack> {
    const timezone = await orgTimezone(ctx);
    const { name } = await ctx.db.organisation.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { name: true },
    });
    return this.upToDate(ctx, fixtureId, async (tx) => {
      const { rights } = await openMatch(tx, ctx.userId, fixtureId);
      const covered = await tx.matchSeat.findMany({
        where: { fixtureId, userId: ctx.userId, kind: 'covering' },
        select: { side: true },
      });
      const mySides = sidesOf(rights);
      const full = new Set([...mySides, ...covered.map((seat) => seat.side)]);
      const [fixture] = await this.withNames(tx, [await readFixtureView(tx, fixtureId)]);
      const state = await this.readState(tx, fixtureId);
      const { seasonId, home, away } = fixture as ScoringFixture;
      const { lineups, events } = state;
      const appointments = await readAppointments(tx, fixtureId);
      const squad = (side: SideKey, teamId: string) =>
        this.players(tx, seasonId, teamId, lineups[side], events, full.has(side));
      return {
        fixture: fixture as ScoringFixture,
        timezone,
        squads: {
          home: await squad('home', home.id),
          away: await squad('away', away.id),
        },
        mySides,
        teamSides: teamSidesOf(rights),
        everyTeam: rights.all,
        byCode: rights.byCode,
        orgName: name,
        officials: appointments.map(({ role, name }) => ({ role, name })),
        state,
      };
    });
  }

  state(ctx: ClubCtx, fixtureId: string): Promise<ScoringState> {
    return ctx.db.$transaction((tx) => this.readState(tx, fixtureId), SNAPSHOT);
  }

  /** The state for a phone that has `revision`; null when that is still the match's. */
  stateSince(ctx: ClubCtx, fixtureId: string, revision?: number): Promise<ScoringState | null> {
    return this.upToDate(ctx, fixtureId, async (tx) => {
      await openMatch(tx, ctx.userId, fixtureId);
      if (revision !== undefined) {
        const now = await tx.matchState.findUnique({
          where: { fixtureId },
          select: { revision: true },
        });
        if ((now?.revision ?? 0) === revision) return null;
      }
      return this.readState(tx, fixtureId);
    });
  }

  /**
   * Reads something of the match for somebody who may open it, which `read` checks. When its
   * result could not be made again earlier, that is tried now, and the match is read once more.
   */
  private async upToDate<T>(
    ctx: ClubCtx,
    fixtureId: string,
    read: (tx: TenantTx) => Promise<T>,
  ): Promise<T> {
    const [found, stale] = await ctx.db.$transaction(
      async (tx) => [await read(tx), await isStale(tx, fixtureId)] as const,
      SNAPSHOT,
    );
    if (!stale || !(await this.renewal.renew(ctx, fixtureId))) return found;
    return ctx.db.$transaction(read, SNAPSHOT);
  }

  async withNames(db: TenantTx, views: FixtureView[]): Promise<ScoringFixture[]> {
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
   * names for the team: a lineup may hold players who are not in the squad. `full` is false
   * for whoever may not see the squad: then only those whom the match names.
   */
  private async players(
    tx: TenantTx,
    seasonId: string,
    teamId: string,
    lineup: readonly PackLineupEntry[],
    events: readonly EventView[],
    full: boolean,
  ): Promise<PackPlayer[]> {
    const inMatch = new Set([
      ...lineup.map((e) => e.playerId),
      ...events
        .filter((e) => e.teamId === teamId)
        .flatMap((e) => [e.playerId, e.secondaryPlayerId])
        .filter((id): id is string => id !== null),
    ]);
    const members = await tx.squadMember.findMany({
      where: { seasonId, teamId, ...(full ? {} : { playerId: { in: [...inMatch] } }) },
      select: { playerId: true, shirtNumber: true, position: true },
    });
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

  /** The match as it is in the caller's transaction. */
  async readState(tx: TenantTx, fixtureId: string): Promise<ScoringState> {
    const fixture = await readFixtureView(tx, fixtureId);
    const agreed = await tx.fixture.findUnique({
      where: { id: fixtureId },
      select: { verification: true, refereeMustSign: true },
    });
    const refereeMustSign = await needsReferee(tx, {
      ...fixture,
      refereeMustSign: agreed?.refereeMustSign ?? null,
    });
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
      select: {
        role: true,
        method: true,
        name: true,
        userId: true,
        reason: true,
        appointedName: true,
        side: true,
        signedAt: true,
      },
      orderBy: { role: 'asc' },
    });
    const seats: Seat[] = [];
    const held = await tx.matchSeat.findMany({ where: { fixtureId } });
    for (const side of SIDES) {
      const seat = held.find((s) => s.side === side);
      if (!seat) continue;
      const { deviceId, kind, doneAt } = seat;
      seats.push({ side, deviceId, name: await scorerName(tx, seat.userId), kind, doneAt });
    }
    const clockPhone =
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
    const twoTeam = state?.twoTeam ?? false;
    // Nobody marks a match of one phone as stale: it gets its result with the next finish.
    const waits = !twoTeam && agreed?.verification === 'provisional';
    const resultStale =
      (state?.resultStale ?? false) || (waits && !(await this.results.isStillMade(tx, fixtureId)));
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
      resultStale,
      resultProblem: state?.resultProblem ?? null,
      recordHash: hashOfMatch({
        fixture: { ...fixture, homeTeamId: fixture.home.id, awayTeamId: fixture.away.id },
        ...{ refereeMustSign, signOffs, state, resultStale, lineups, events },
      }),
      verification: agreed?.verification ?? null,
      refereeMustSign,
      seats,
      clockPhone,
      twoTeam,
      lineups: { home: lineupOf(fixture.home.id), away: lineupOf(fixture.away.id) },
      events: events.map(toEventView),
      signOffs,
      flags: await readFlags(tx, fixtureId),
    };
  }
}
