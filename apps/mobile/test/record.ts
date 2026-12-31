import { createHash } from 'node:crypto';
import type { RefereeSignInput, ScoringFixture, ScoringState, SideKey, SignOff } from '@ss/sdk';
import { MatchError, reduceMatch } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';

const SIDES = ['home', 'away'] as const;
const TEAM_ROLE = { home: 'HOME_TEAM', away: 'AWAY_TEAM' } as const;

/** Somebody with an account, and the teams that they are linked to. */
export type Signer = { userId: string; name: string; teamSides: SideKey[] };

/** The server refuses a signature: the status and the key of its answer. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    key: string,
  ) {
    super(key);
  }
}

/**
 * What the real server does with the result of a match of two teams, and with those who sign
 * it. See verification.ts, result-renewal.service.ts and signing.service.ts of the API.
 */
export function recordOf(of: ScoringFixture, state: ScoringState) {
  const isMade = () => state.status === 'COMPLETED' && state.resultSource === 'EVENTS';
  const signed = (role: SignOff['role']) => state.signOffs.find((s) => s.role === role);
  const events = () => state.events.filter((e) => !e.voided);

  function verification(): ScoringState['verification'] {
    if (!isMade()) return null;
    if (signed('LEAGUE')) return 'league';
    if (!state.twoTeam) {
      if (state.refereeMustSign && !signed('REFEREE')) return 'provisional';
      return state.signOffs.length > 0 ? 'onePhone' : null;
    }
    return signed('HOME_TEAM') && signed('AWAY_TEAM') ? 'confirmed' : 'provisional';
  }
  function hash(): string | null {
    if (!isMade() || !state.twoTeam || state.resultStale) return null;
    const entries = events()
      .map(({ type, teamId, playerId, secondaryPlayerId, position, period, clockMs }) =>
        JSON.stringify([type, teamId, playerId, secondaryPlayerId, position, period, clockMs]),
      )
      .sort();
    const { name, appointedName, side } = signed('REFEREE') ?? {};
    const referee = [name, appointedName, side];
    const record = JSON.stringify([state.officialScore, state.lineups, entries, referee]);
    return createHash('sha256').update(record).digest('hex');
  }
  const checkResult = (): void => {
    if (verification() === 'league') throw new Refusal(409, 'scoring.finished');
    if (state.resultSource === 'MANUAL') throw new Refusal(409, 'scoring.resultEntered');
    if (state.status !== 'COMPLETED') throw new Refusal(409, 'scoring.notFinished');
    if (!state.twoTeam) throw new Refusal(409, 'scoring.flagNotTwoTeam');
  };
  const checkRecord = (recordHash: string): void => {
    checkResult();
    if (hash() !== recordHash) throw new Refusal(409, 'scoring.recordChanged');
  };
  const checkFlags = (): void => {
    if (state.flags.some((f) => f.outcome === 'open')) throw new Refusal(409, 'scoring.flagsOpen');
  };
  const checkDone = (): void => {
    if (SIDES.some((s) => !state.seats.some((seat) => seat.side === s && seat.doneAt))) {
      throw new Refusal(409, 'scoring.notDone');
    }
  };
  /** Of the referee: the hash that was sent with the name. */
  let refereeHash: string | null = null;
  type Written = Pick<SignOff, 'role' | 'method' | 'name' | 'userId' | 'reason'> & Partial<SignOff>;
  const write = (signOff: Written) => {
    const signedAt = new Date().toISOString();
    state.signOffs = [...state.signOffs, { appointedName: null, side: null, signedAt, ...signOff }];
    state.revision += 1;
  };

  return {
    verification,
    /** A finish would change nothing. */
    isCurrent: () => isMade() && state.twoTeam && !state.resultStale,
    /** What follows from the rest of the state. */
    refresh(): void {
      state.verification = verification();
      state.recordHash = hash();
    },
    /** An entry, a lineup or who records the match has changed. */
    changed(): void {
      state.signOffs = [];
      if (isMade() && state.twoTeam)
        Object.assign(state, { resultStale: true, resultProblem: null });
    },
    /** A new disagreement: it cannot stand next to a confirmed result. */
    flagged(): void {
      if (!['confirmed', 'league'].includes(verification() ?? '')) return;
      state.signOffs = state.signOffs.filter((s) => s.role === 'REFEREE');
    },
    /** The result follows the entries, or stays when they make none. */
    renew(): void {
      if (!isMade() || !state.twoTeam || !state.resultStale || state.resultProblem) return;
      const def = SPORTS.get(of.sport);
      if (!def) throw new Error(of.sport);
      state.revision += 1;
      try {
        // The engine knows no null.
        const plain = <T extends object>(row: T) =>
          Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
        const lineups = {
          home: state.lineups.home.map(plain),
          away: state.lineups.away.map(plain),
        } as never;
        const { home, away } = reduceMatch(def, {
          lineups,
          events: events().map((e) => ({
            ...plain(e),
            side: e.teamId === of.home.id ? 'home' : 'away',
          })) as never,
        });
        if (!def.allowsDraw && home.score === away.score) {
          state.resultProblem = 'results.drawNotAllowed';
          return;
        }
        state.officialScore = { home: home.score, away: away.score };
        state.resultStale = false;
      } catch (err) {
        if (!(err instanceof MatchError)) throw err;
        state.resultProblem = err.key;
      }
    },
    /** `POST …/sign`, with its checks in the order of the API. */
    sign({ userId, name, teamSides }: Signer, side: SideKey, recordHash: string): void {
      if (!teamSides.includes(side)) throw new Refusal(403, 'scoring.teamForbidden');
      checkRecord(recordHash);
      if (signed(TEAM_ROLE[side])) return;
      checkFlags();
      checkDone();
      if (state.refereeMustSign && !signed('REFEREE')) {
        throw new Refusal(409, 'scoring.refereeFirst');
      }
      const other = signed(TEAM_ROLE[side === 'home' ? 'away' : 'home']);
      if (other?.userId === userId) throw new Refusal(409, 'scoring.sameSigner');
      write({ role: TEAM_ROLE[side], method: 'account', name, userId, reason: null });
    },
    /** `POST …/referee-sign`, on the phone of `side`. */
    refereeSign(
      { userId, side }: { userId: string; side: SideKey | null },
      { name, recordHash }: RefereeSignInput,
      appointedName: string | null,
    ): void {
      checkResult();
      const before = signed('REFEREE');
      if (before?.name === name && before.userId === userId && refereeHash === recordHash) return;
      if (hash() !== recordHash) throw new Refusal(409, 'scoring.recordChanged');
      checkFlags();
      checkDone();
      state.signOffs = [];
      refereeHash = recordHash;
      const by = { userId, side, reason: null };
      write({ role: 'REFEREE', method: 'typed', name, appointedName, ...by });
    },
    /** An admin confirms the result on the website. */
    confirm(name: string, reason: string): void {
      if (verification() === 'confirmed') throw new Refusal(409, 'scoring.finished');
      checkRecord(hash() ?? '');
      checkFlags();
      write({ role: 'LEAGUE', method: 'league', name, userId: 'admin', reason });
    },
  };
}
