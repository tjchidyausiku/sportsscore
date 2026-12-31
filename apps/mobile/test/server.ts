import { randomUUID } from 'node:crypto';
import type {
  EventRef,
  MatchFlag,
  MatchPart,
  Me,
  OrgWithRoles,
  RefereeSignInput,
  Role,
  ScoringFixture,
  ScoringOp,
  ScoringPack,
  ScoringState,
  Seat,
  SideKey,
  SignInput,
  SyncInput,
  SyncOpResult,
  SyncResult,
} from '@ss/sdk';
import type { NewOp } from '@ss/scoring';
import { liveScore } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';
import { network, secure } from './fakes';
import { recordOf, Refusal as SignRefusal } from './record';

/** A server that behaves: tests change single answers with `network.on`. */

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

let issued = 0;
/** An access token as the API makes them: valid for 15 minutes. */
export function accessToken(): string {
  const iat = Math.floor(Date.now() / 1000);
  issued += 1;
  return `${b64({ alg: 'HS256' })}.${b64({ sub: 'u1', iat, exp: iat + 900, n: issued })}.sig`;
}
export const pair = (refreshToken: string) => ({ accessToken: accessToken(), refreshToken });

export const ME: Me = {
  id: 'u1',
  email: 'rudo@example.com',
  displayName: 'Rudo Moyo',
  locale: 'en',
  memberships: [{ organisationId: 'o1', role: 'SCORER' }],
};

export function org(id: string, name: string, roles: Role[], timezone = 'Africa/Harare') {
  return {
    id,
    type: 'LEAGUE',
    name,
    slug: id,
    countryCode: 'ZW',
    parentId: null,
    logoUrl: null,
    primaryColor: null,
    defaultLocale: 'en',
    timezone,
    createdAt: '2026-01-01T00:00:00.000Z',
    roles,
    teamIds: [],
  } satisfies OrgWithRoles;
}
export const ORG = org('o1', 'Harare League', ['SCORER']);

export function fixture(
  id: string,
  home: string,
  away: string,
  kickoffAt: string,
  over: Partial<ScoringFixture> = {},
): ScoringFixture {
  return {
    id,
    divisionId: 'd1',
    divisionName: 'Premier',
    competitionName: 'League Cup',
    seasonId: 's1',
    round: 1,
    home: { id: `${id}-h`, name: home, logoUrl: null },
    away: { id: `${id}-a`, name: away, logoUrl: null },
    venue: { id: 'v1', name: 'Rufaro' },
    kickoffAt,
    status: 'SCHEDULED',
    homeResult: null,
    awayResult: null,
    resultSource: null,
    sport: 'football',
    ...over,
  };
}

export function pack(of: ScoringFixture): ScoringPack {
  const now = new Date().toISOString();
  return {
    fixture: of,
    timezone: 'Africa/Harare',
    squads: {
      home: [{ playerId: 'p1', name: 'Tino Banda', shirtNumber: 9, position: null }],
      away: [],
    },
    mySides: ['home', 'away'],
    teamSides: [],
    everyTeam: true,
    byCode: false,
    orgName: 'Harare League',
    officials: [],
    state: {
      revision: 0,
      status: of.status,
      period: 0,
      running: false,
      periodEnded: false,
      elapsedMs: 0,
      serverNow: now,
      anchorAt: now,
      homeScore: 0,
      awayScore: 0,
      resultSource: null,
      officialScore: null,
      seats: [],
      clockPhone: null,
      twoTeam: false,
      lineups: { home: [], away: [] },
      events: [],
      signOffs: [],
      flags: [],
      resultStale: false,
      resultProblem: null,
      recordHash: null,
      verification: null,
      refereeMustSign: false,
    },
  };
}

/** Where a phone asks whether the match has changed. */
export const STATE = 'GET /orgs/*/scoring/fixtures/*/state';

/** Where somebody signs for their team. */
export const SIGN = 'POST /orgs/*/scoring/fixtures/*/sign';

/** Where the name of the referee goes. */
export const REFEREE_SIGN = 'POST /orgs/*/scoring/fixtures/*/referee-sign';

/** Where a phone asks for the matches that its user joined with a code. */
export const JOINED = 'GET /scoring/joined';

/** Answers everything the app asks for a scorer of `ORG`. */
export function serve({ orgs = [ORG], fixtures = [] as ScoringFixture[], me = ME } = {}): void {
  network.on('POST /auth/login', () => ({ status: 200, body: { user: me, ...pair('refresh-1') } }));
  network.on('POST /auth/logout', { status: 204 });
  network.on('POST /auth/refresh', () => ({ status: 200, body: pair('refresh-2') }));
  network.on('GET /me', { status: 200, body: me });
  network.on('GET /orgs', { status: 200, body: orgs });
  network.on(JOINED, { status: 200, body: [] });
  network.on('GET /orgs/*/scoring/fixtures', { status: 200, body: fixtures });
  network.on('GET /orgs/*/scoring/fixtures/*', (request) => {
    const found = fixtures.find((f) => request.path.endsWith(f.id));
    return found
      ? { status: 200, body: pack(found) }
      : { status: 404, body: { message: 'fixtures.notFound' } };
  });
  network.on(STATE, (request) => {
    const found = fixtures.find((f) => request.path.includes(`/${f.id}/`));
    const asked = new URLSearchParams(request.path.split('?')[1]).get('revision');
    return { status: 200, body: { state: found && asked !== '0' ? pack(found).state : null } };
  });
  network.on('POST /orgs/*/scoring/fixtures/*/sync', (request) => {
    const { ops } = request.body as { ops: { opId: string }[] };
    const id = request.path.split('/').at(-2);
    const found = fixtures.find((f) => f.id === id) ?? fixture(String(id), 'A', 'B', '');
    return {
      status: 200,
      body: {
        results: ops.map(({ opId }) => ({ opId, outcome: 'applied' })),
        state: pack(found).state,
      },
    };
  });
}

function refOf(op: ScoringOp): EventRef | undefined {
  if (op.kind === 'void') return op;
  return op.kind === 'event' ? op.replaces : op.kind === 'flag' ? op.about : undefined;
}

/** The operation that another one is about. */
const aboutOp = (op: ScoringOp): string | undefined =>
  op.kind === 'withdrawFlag' ? op.flagOpId : refOf(op)?.eventOpId;

/** The API's answer when another phone has what every one of these operations needs. */
export function takenAnswer(body: unknown, state: ScoringState, holderName: string) {
  const { ops } = body as SyncInput;
  const results = ops.map(({ opId, kind }): SyncOpResult => {
    const part = kind === 'clock' || kind === 'finish' ? 'clock' : 'home';
    return { opId, outcome: 'taken', part, holderName };
  });
  const seat = { deviceId: 'other', name: holderName };
  const seats: Seat[] = [{ side: 'home', ...seat, kind: 'neutral', doneAt: null }];
  return { status: 200, body: { results, state: { ...state, seats, clockPhone: seat } } };
}

/** All that SecureStore holds, as text. */
export const secrets = (): string =>
  [...secure.items].flatMap(([key, value]) => (key === 'scoringPhone' ? [] : [value])).join('\n');

type Entry = ScoringPack['state']['lineups']['home'][number];

/** `[number, name, position]`, the starters first. Ids are the side and the number: `h9`. */
export type TeamSheet = { starters: Person[]; bench: Person[] };
type Person = [number, string, string?];

type EventOp = Extract<NewOp, { kind: 'event' }>;
/** Somebody who records, with their sides as in a pack. */
type Who = { name: string; mySides: SideKey[]; teamSides: SideKey[] };
/** Admins and neutral scorers may record both teams without a link to them. */
const mayAll = ({ mySides, teamSides }: Who) => mySides.length === 2 && teamSides.length < 2;

/**
 * A server that keeps one match, as the real one does: it applies operations once, in order,
 * and answers with the match as it then is. Tests change `state` for what others did.
 */
export function matchServer(of: ScoringFixture, home: TeamSheet, away: TeamSheet) {
  const start = pack(of);
  const { state } = start;
  const sides = { home, away };
  const record = recordOf(of, state);
  for (const side of ['home', 'away'] as const) {
    const all = [...sides[side].starters, ...sides[side].bench];
    const idOf = (n: number) => `${side === 'home' ? 'h' : 'a'}${n}`;
    start.squads[side] = all.map(([n, name, position]) => ({
      playerId: idOf(n),
      name,
      shirtNumber: n,
      position: position ?? null,
    }));
    state.lineups[side] = all.map(([n, , position]): Entry => ({
      playerId: idOf(n),
      starter: sides[side].starters.some(([other]) => other === n),
      shirtNumber: n,
      position: position ?? null,
    }));
  }
  /** The name of the appointed one. */
  const referee = () => start.officials.find((o) => o.role === 'REFEREE')?.name ?? null;
  /** What the actions make. */
  const score = () => {
    const def = SPORTS.get(of.sport);
    if (!def) throw new Error(of.sport);
    const events = state.events.filter((e) => !e.voided);
    return liveScore(
      def,
      events.map((e) => ({ ...e, side: e.teamId === of.home.id ? 'home' : 'away' })) as never,
    );
  };
  const eventOf = (ref: EventRef) =>
    state.events.find((e) => (ref.eventId ? e.id === ref.eventId : e.clientId === ref.eventOpId));
  /** The events that were voided by the phone itself, and not twice. */
  const ours = new Set<string>();
  /** What was refused for good, and why. */
  const rejected = new Map<string, string>();
  function claim(part: MatchPart, deviceId: string, { name, mySides, teamSides }: Who): void {
    if (part === 'clock') {
      state.clockPhone = { deviceId, name };
      return;
    }
    const kind: Seat['kind'] = teamSides.includes(part)
      ? 'team'
      : mySides.includes(part)
        ? 'neutral'
        : 'covering';
    if (kind !== 'neutral' && !state.twoTeam) {
      state.twoTeam = true;
      record.changed();
    }
    const before = seatOf(part);
    // Another phone has not said that it is done.
    const doneAt = before?.deviceId === deviceId ? before.doneAt : null;
    const seat: Seat = { side: part, deviceId, name, kind, doneAt };
    const others = state.seats.filter((s) => s.side !== part);
    state.seats = part === 'home' ? [seat, ...others] : [...others, seat];
  }
  const settle = (outcome: MatchFlag['outcome'], ends: (flag: MatchFlag) => boolean): void => {
    for (const f of state.flags) if (f.outcome === 'open' && ends(f)) f.outcome = outcome;
  };
  function raise(op: Extract<ScoringOp, { kind: 'flag' }>): void {
    const event = op.about && eventOf(op.about);
    const { opId, side: bySide, missing = null, note = null } = op;
    const about = event?.id ?? null;
    const isOpen = (f: MatchFlag) => f.outcome === 'open' && f.bySide === bySide;
    if (about !== null && state.flags.some((f) => isOpen(f) && f.about === about)) return;
    if (!event?.voided) record.flagged();
    state.flags.push({
      id: `f${state.flags.length + 1}`,
      opId,
      bySide,
      about,
      missing,
      note,
      outcome: event?.voided ? 'corrected' : 'open',
      decidedBy: null,
      decidedAt: null,
    });
  }
  const server = {
    pack: start,
    state,
    /** Every operation that was applied. */
    applied: [] as ScoringOp[],
    /** Gives the key of what is wrong with an operation. */
    refuse: (_: ScoringOp): string | null => null,
    /** Another phone takes these. */
    give(name: string, ...parts: MatchPart[]): void {
      const who = { name, mySides: ['home', 'away'], teamSides: [] } satisfies Who;
      for (const part of parts) claim(part, 'other', who);
      state.revision += 1;
    },
    /** The phone of somebody else, who may record these sides. It sends as the app does. */
    phoneOf(name: string, teamSides: SideKey[], deviceId = 'other') {
      const who = { name, mySides: teamSides, teamSides };
      return (ops: NewOp[], more: Pick<SyncInput, 'take' | 'cover'> = {}): SyncResult => {
        const at = Date.now();
        const sent = ops.map((op) => ({ at, ...op, opId: randomUUID() }) as ScoringOp);
        return server.receive({ deviceId, sentAt: at, ops: sent, ...more }, who);
      };
    },
    /** What the server does with a request of this person. */
    receive: (input: SyncInput, who: Who): SyncResult => receive(input, who),
    /** An admin types the result on the website. */
    typeResult(homeScore: number, awayScore: number): void {
      Object.assign(state, { status: 'COMPLETED', resultSource: 'MANUAL', signOffs: [] });
      state.officialScore = { home: homeScore, away: awayScore };
      state.revision += 1;
      const result = { homeResult: { score: homeScore }, awayResult: { score: awayScore } };
      start.fixture = { ...of, ...result, status: 'COMPLETED', resultSource: 'MANUAL' };
    },
    /** An admin calls the match off on the website, or reinstates it. */
    setStatus(status: 'POSTPONED' | 'CANCELLED' | 'ABANDONED' | 'SCHEDULED'): void {
      Object.assign(state, { status, running: false, seats: [], clockPhone: null });
      state.revision += 1;
      start.fixture = { ...start.fixture, status };
    },
    /** What an admin makes of a flag on the website. */
    decide(id: string, outcome: 'upheld' | 'dismissed', added?: EventOp): void {
      const flag = state.flags.find((f) => f.id === id);
      if (flag?.outcome !== 'open') throw new Error(id);
      // To uphold that something is missing, the admin adds it, and nothing else asks for that.
      if ((outcome === 'upheld' && flag.missing !== null) !== (added !== undefined)) {
        throw new Error('scoring.flagNeedsEvent');
      }
      Object.assign(flag, { outcome, decidedBy: 'Chipo' });
      const event = state.events.find((e) => e.id === flag.about);
      if (event && outcome === 'upheld') {
        event.voided = true;
        record.changed();
        record.renew();
      }
      if (added) {
        server.apply({ ...added, opId: 'web', at: Date.now() });
        server.applied.pop();
        const entry = state.events.at(-1);
        if (entry) entry.clientId = null;
        flag.about = entry?.id ?? null;
        record.renew();
      }
      state.revision += 1;
    },
    /** Somebody of this team signs the match as it is, on another phone. */
    signFor(side: SideKey, name = 'Tendai', userId = 'u2'): void {
      record.refresh();
      record.sign({ userId, name, teamSides: [side] }, side, state.recordHash ?? '');
    },
    /** The referee's name is typed on the phone of this team, or on that of a league scorer. */
    refereeSigns(name: string, side: SideKey | null, userId = 'u2'): void {
      record.refresh();
      record.refereeSign({ userId, side }, { name, recordHash: state.recordHash ?? '' }, referee());
    },
    /** An admin confirms the result on the website. */
    confirm: record.confirm,
    answer(): ScoringPack {
      record.refresh();
      return {
        ...start,
        everyTeam: mayAll({ name: '', ...start }),
        state: { ...state, serverNow: new Date().toISOString() },
      };
    },
    /** What the server does with an operation. */
    apply(op: ScoringOp): void {
      server.applied.push(op);
      state.revision += 1;
      if (op.kind === 'lineup') {
        state.lineups[op.teamId === of.home.id ? 'home' : 'away'] = op.entries as Entry[];
      } else if (op.kind === 'clock') {
        const { period, running, periodEnded, elapsedMs } = op;
        const anchorAt = new Date(op.at).toISOString();
        Object.assign(state, { period, running, periodEnded, elapsedMs, anchorAt });
        if (running || periodEnded) state.status = 'LIVE';
      } else if (op.kind === 'event') {
        const seq = state.events.length + 1;
        state.events.push({
          id: `e${seq}`,
          fixtureId: of.id,
          seq,
          type: op.type,
          teamId: op.teamId,
          playerId: op.playerId ?? null,
          secondaryPlayerId: op.secondaryPlayerId ?? null,
          clockMs: op.clockMs,
          period: op.period,
          position: op.position ?? null,
          clientId: op.opId,
          voided: false,
          voidedAt: null,
          createdAt: new Date().toISOString(),
        });
        const side = op.teamId === of.home.id ? 'home' : 'away';
        settle('corrected', (f) => f.id === op.answers && !f.about && f.bySide !== side);
      } else if (op.kind === 'void') {
        const event = eventOf(op);
        if (event) {
          if (event.voided) ours.delete(event.id);
          else ours.add(event.id);
          event.voided = true;
          settle('corrected', (f) => f.about === event.id);
        }
      } else if (op.kind === 'flag') {
        raise(op);
      } else if (op.kind === 'withdrawFlag') {
        settle('withdrawn', (f) => f.opId === op.flagOpId);
      } else if (op.kind === 'done') {
        // The seat holds it: see `receive`.
      } else if (op.kind === 'finish' && record.isCurrent()) {
        // It has this result already, and perhaps the signatures of the teams.
        state.clockPhone = null;
        return;
      } else if (op.kind === 'finish') {
        Object.assign(state, { status: 'COMPLETED', resultSource: 'EVENTS', running: false });
        state.clockPhone = null;
        const { home, away } = score();
        state.officialScore = { home, away };
        Object.assign(state, { resultStale: false, resultProblem: null });
      } else {
        const { role, name } = op;
        const signedAt = new Date(op.at).toISOString();
        state.signOffs = [
          ...state.signOffs.filter((s) => s.role !== role),
          {
            ...{ role, method: 'typed', name, userId: null, reason: null, side: null, signedAt },
            appointedName: role === 'REFEREE' ? referee() : null,
          },
        ];
      }
      if (['event', 'void', 'lineup'].includes(op.kind)) record.changed();
      if (op.kind === 'finish') state.signOffs = [];
    },
  };
  function brokenFlag(op: Extract<ScoringOp, { kind: 'flag' }>, deviceId: string, who: Who) {
    if (!state.twoTeam && !who.teamSides.includes(op.side)) return 'scoring.flagNotTwoTeam';
    const other = op.side === 'home' ? 'away' : 'home';
    if (seatOf(other)?.deviceId === deviceId) return 'scoring.flagSamePhone';
    if (!op.about) return null;
    const event = eventOf(op.about);
    if (!event) return 'results.eventNotFound';
    if (event.teamId === of[op.side].id) return 'scoring.flagOwnEntry';
    const before = state.flags.filter((f) => f.about === event.id && f.bySide === op.side);
    const isDecided = !event.voided && before.some((f) => f.outcome === 'dismissed');
    return isDecided ? 'scoring.flagDecided' : null;
  }
  /** The league has confirmed the result, and they may not act for every team. */
  const isSettled = (who: Who): boolean => record.verification() === 'league' && !mayAll(who);
  const broken = (op: ScoringOp, deviceId: string, who: Who): string | null => {
    const changes = ['lineup', 'event', 'void', 'flag', 'finish', 'done'].includes(op.kind);
    if (changes && isSettled(who)) return 'scoring.finished';
    if (op.kind === 'done' && !state.twoTeam && !who.teamSides.includes(op.side)) {
      return 'scoring.flagNotTwoTeam';
    }
    if (op.kind === 'signOff' && state.twoTeam) return 'scoring.signOnline';
    if (op.kind === 'flag') return brokenFlag(op, deviceId, who);
    if (op.kind === 'withdrawFlag' && !state.flags.some((f) => f.opId === op.flagOpId)) {
      return 'scoring.flagNotFound';
    }
    if (op.kind === 'finish' && state.resultSource === 'MANUAL') return 'scoring.resultEntered';
    if (op.kind === 'clock' && state.status === 'COMPLETED') return 'scoring.finished';
    if (op.kind === 'void' && !eventOf(op)) return 'results.eventNotFound';
    if (op.kind === 'signOff') {
      if (state.status !== 'COMPLETED') return 'scoring.notFinished';
      const { home, away } = state.officialScore ?? {};
      if (op.homeScore !== home || op.awayScore !== away) return 'scoring.otherScore';
    }
    if (op.kind === 'event' && op.replaces) {
      const replaced = eventOf(op.replaces);
      const isRemoved = replaced
        ? !ours.has(replaced.id)
        : rejected.get(op.replaces.eventOpId ?? '') === 'scoring.eventRemoved';
      if (isRemoved) return 'scoring.eventRemoved';
    }
    return null;
  };
  const ending = ['clock', 'finish', 'signOff', 'done'];
  const held = (op: ScoringOp): boolean =>
    state.status === 'ABANDONED'
      ? ending.includes(op.kind)
      : ['POSTPONED', 'CANCELLED'].includes(state.status) && op.kind !== 'lineup';
  /** Of a side that the user neither may record nor covers, only whom the match names. */
  const squadOf = (side: SideKey) => {
    const seat = seatOf(side);
    const covers = seat?.kind === 'covering' && seat.name === ME.displayName;
    if (start.mySides.includes(side) || covers) return start.squads[side];
    const named = new Set([
      ...state.lineups[side].map((e) => e.playerId),
      ...state.events.flatMap((e) => [e.playerId, e.secondaryPlayerId]),
    ]);
    return start.squads[side].filter((p) => named.has(p.playerId));
  };
  network.on('GET /orgs/*/scoring/fixtures/*', () => {
    const squads = { home: squadOf('home'), away: squadOf('away') };
    return { status: 200, body: { ...server.answer(), squads } };
  });
  const seatOf = (side: SideKey) => state.seats.find((s) => s.side === side);
  /** The sides that an operation writes for. `before`: what came before it in the request. */
  function sidesOf(op: ScoringOp, before: ScoringOp[]): SideKey[] {
    if (op.kind === 'flag' || op.kind === 'done') return [op.side];
    if (op.kind === 'withdrawFlag') {
      const flag = state.flags.find((f) => f.opId === op.flagOpId);
      return flag ? [flag.bySide] : [];
    }
    const ref = refOf(op);
    const logged = before.find((o) => o.opId === ref?.eventOpId);
    const teams = [
      op.kind === 'event' || op.kind === 'lineup' ? op.teamId : null,
      (ref && eventOf(ref)?.teamId) ?? (logged?.kind === 'event' ? logged.teamId : null),
    ];
    const sides = (['home', 'away'] as const).filter((side) => teams.includes(of[side].id));
    return teams[0] === of.away.id ? sides.reverse() : sides;
  }
  type Refusal = Omit<SyncOpResult, 'opId'> & { part: MatchPart };
  /** Why this phone may not do it now: the right to the side comes before its seat. */
  function refusalOf(
    op: ScoringOp,
    sides: SideKey[],
    deviceId: string,
    { mySides, teamSides }: Who,
  ): Refusal | null {
    for (const part of sides) {
      const seat = seatOf(part);
      const covers = seat?.kind === 'covering' && seat.deviceId === deviceId;
      if (!mySides.includes(part) && !covers) {
        return { outcome: 'forbidden', part, error: 'scoring.teamForbidden' };
      }
    }
    for (const part of op.kind === 'lineup' ? [] : sides) {
      const seat = seatOf(part);
      const isGivenBack = seat?.kind === 'covering' && teamSides.includes(part);
      if (seat && seat.deviceId !== deviceId && !isGivenBack) {
        return { outcome: 'taken', part, holderName: seat.name };
      }
    }
    const { clockPhone } = state;
    const needsClock = op.kind === 'clock' || op.kind === 'finish';
    return needsClock && clockPhone && clockPhone.deviceId !== deviceId
      ? { outcome: 'taken', part: 'clock', holderName: clockPhone.name }
      : null;
  }
  network.on(STATE, ({ path }) => {
    const known = new URLSearchParams(path.split('?')[1]).get('revision');
    const isSame = known === String(state.revision);
    return { status: 200, body: { state: isSame ? null : server.answer().state } };
  });
  network.on('POST /orgs/*/scoring/fixtures/*/sync', ({ body }) => {
    const { mySides, teamSides } = start;
    const who = { name: ME.displayName, mySides, teamSides };
    return { status: 200, body: receive(body as SyncInput, who) };
  });
  network.on(SIGN, ({ body }) => {
    const { side, recordHash } = body as SignInput;
    const { id: userId, displayName: name } = ME;
    try {
      record.sign({ userId, name, teamSides: start.teamSides }, side, recordHash);
    } catch (err) {
      if (!(err instanceof SignRefusal)) throw err;
      return { status: err.status, body: { message: err.message } };
    }
    return { status: 200, body: server.answer().state };
  });
  network.on(REFEREE_SIGN, ({ body }) => {
    const side = mayAll({ name: '', ...start }) ? null : (start.teamSides[0] ?? null);
    try {
      record.refereeSign({ userId: ME.id, side }, body as RefereeSignInput, referee());
    } catch (err) {
      if (!(err instanceof SignRefusal)) throw err;
      return { status: err.status, body: { message: err.message } };
    }
    return { status: 200, body: server.answer().state };
  });
  function receive({ ops, take = [], cover = [], deviceId }: SyncInput, who: Who): SyncResult {
    const mine = (part: MatchPart) => claim(part, deviceId, who);
    if (!['POSTPONED', 'CANCELLED'].includes(state.status) && !isSettled(who)) {
      const free = cover.filter((side) => !seatOf(side) && !take.includes(side));
      for (const part of [...take, ...free]) {
        const seat = part === 'clock' ? undefined : seatOf(part);
        const covers = seat?.kind === 'covering' && seat.deviceId === deviceId;
        if (part !== 'clock' && !who.mySides.includes(part) && seat && !covers) continue;
        mine(part);
        state.revision += 1;
      }
    }
    /** What was refused in this request stays so until it ends, and so does what is about it. */
    const parts = new Map<MatchPart, Refusal>();
    const refused = new Map<string, Refusal>();
    const results = ops.map((op, i): SyncOpResult => {
      const { opId } = op;
      if (server.applied.some((a) => a.opId === opId)) return { opId, outcome: 'duplicate' };
      const before = rejected.get(opId);
      if (before !== undefined) return { opId, outcome: 'rejected', error: before };
      if (held(op)) return { opId, outcome: 'held' };
      const sides = sidesOf(op, ops.slice(0, i));
      const needsClock = op.kind === 'clock' || op.kind === 'finish';
      const earlier = (needsClock ? (['clock'] as const) : sides)
        .map((part) => parts.get(part))
        .find((r) => r && (op.kind !== 'lineup' || r.outcome === 'forbidden'));
      const refusal =
        refused.get(aboutOp(op) ?? '') ?? earlier ?? refusalOf(op, sides, deviceId, who);
      if (refusal) {
        parts.set(refusal.part, refusal);
        refused.set(opId, refusal);
        return { opId, ...refusal };
      }
      if (op.kind === 'signOff' && !state.twoTeam && !mayAll(who)) {
        return { opId, outcome: 'held', error: 'orgs.forbidden' };
      }
      const error = server.refuse(op) ?? broken(op, deviceId, who);
      if (error !== null) {
        rejected.set(opId, error);
        return { opId, outcome: 'rejected', error };
      }
      server.apply(op);
      if (op.kind === 'clock') mine('clock');
      if (['event', 'void', 'flag', 'withdrawFlag', 'done'].includes(op.kind)) sides.forEach(mine);
      if (op.kind === 'done') {
        const seat = seatOf(op.side);
        if (seat) seat.doneAt ??= new Date(op.at).toISOString();
      }
      return { opId, outcome: 'applied' };
    });
    record.renew();
    return { results, state: server.answer().state };
  }
  return server;
}
