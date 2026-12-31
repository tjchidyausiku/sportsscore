import type { ScoringOp, ScoringPack, ScoringState, SideKey, SyncOpResult } from '@ss/sdk';
import { inOrder, needsClock, SIDES, sidesOfOp, withDependents } from './sides';
import type {
  ClockState,
  NewOp,
  Problem,
  RequestTimes,
  ScoringStore,
  SqlDb,
  SqlValue,
  StoredPack,
} from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One entry per version of the schema, each run once. Never change one that has been
 * released: add another.
 *
 * `matches.info` is the pack without its state. `info_at` and `state_at` are the server's
 * times of the answers they came from; `touched_at` is the phone's.
 * `server_clock` has one row, for the whole phone: see `learnServerTime`.
 * `match_users.own` is the part of the pack that depends on the user, `own_at` the server's time
 * of it; null until a version that knows these has heard it.
 * `match_sides.sides` and `local_clock.clock` are JSON; the clock is in the phone's time.
 */
const MIGRATIONS = [
  `CREATE TABLE matches (
     fixture_id TEXT PRIMARY KEY NOT NULL,
     org_id TEXT NOT NULL,
     info TEXT NOT NULL,
     info_at INTEGER NOT NULL,
     state TEXT NOT NULL,
     revision INTEGER NOT NULL,
     state_at INTEGER NOT NULL,
     touched_at INTEGER NOT NULL
   );
   CREATE TABLE server_clock (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     min_ahead INTEGER NOT NULL,
     max_ahead INTEGER NOT NULL
   );
   CREATE TABLE match_users (
     user_id TEXT NOT NULL,
     fixture_id TEXT NOT NULL,
     PRIMARY KEY (user_id, fixture_id)
   );
   CREATE TABLE ops (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     op_id TEXT NOT NULL UNIQUE,
     user_id TEXT NOT NULL,
     org_id TEXT NOT NULL,
     fixture_id TEXT NOT NULL,
     op TEXT NOT NULL
   );
   CREATE INDEX ops_by_fixture ON ops (fixture_id, seq);
   CREATE TABLE problems (
     seq INTEGER PRIMARY KEY NOT NULL,
     op_id TEXT NOT NULL UNIQUE,
     user_id TEXT NOT NULL,
     org_id TEXT NOT NULL,
     fixture_id TEXT NOT NULL,
     op TEXT NOT NULL,
     error TEXT NOT NULL,
     rejected_at INTEGER NOT NULL
   );
   CREATE INDEX problems_by_fixture ON problems (fixture_id, seq);`,
  `ALTER TABLE match_users ADD COLUMN own TEXT;
   ALTER TABLE match_users ADD COLUMN own_at INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE match_sides (
     user_id TEXT NOT NULL,
     fixture_id TEXT NOT NULL,
     sides TEXT NOT NULL,
     PRIMARY KEY (user_id, fixture_id)
   );
   CREATE TABLE local_clock (
     fixture_id TEXT PRIMARY KEY NOT NULL,
     clock TEXT NOT NULL
   );`,
];

interface MatchRow {
  org_id: string;
  info: string;
  own: string | null;
  state: string;
  min_ahead: number;
  max_ahead: number;
}

/**
 * The matches as one user has them. Whoever has a match has a server clock too: `savePack`
 * writes both.
 */
const SELECT_MATCH = `SELECT m.*, u.own, c.min_ahead, c.max_ahead
  FROM matches m CROSS JOIN server_clock c
  LEFT JOIN match_users u ON u.fixture_id = m.fixture_id AND u.user_id = ?`;

/** What a pack says about its user, and not about the match. */
type Own = Pick<ScoringPack, 'squads' | 'mySides' | 'teamSides' | 'everyTeam' | 'byCode'>;
/** Of somebody whose rights the phone never heard, the server decides. */
const UNKNOWN: Own = {
  ...{ squads: { home: [], away: [] }, mySides: [...SIDES], teamSides: [], everyTeam: true },
  byCode: false,
};
/** What a match that an earlier version kept may not have. */
const OLDER_MATCH: Pick<ScoringPack, 'officials' | 'orgName'> = { officials: [], orgName: '' };
/** What a state that an earlier version kept may not have. */
const OLDER = {
  ...{ seats: [], clockPhone: null, twoTeam: false, flags: [] },
  ...{ resultStale: false, resultProblem: null, recordHash: null, verification: null },
  refereeMustSign: false,
};

interface ProblemRow {
  op_id: string;
  user_id: string;
  org_id: string;
  fixture_id: string;
  op: string;
  error: string;
  rejected_at: number;
}

export interface StoreOptions {
  /** The phone's time in epoch milliseconds. */
  now?: () => number;
  /** Makes a UUID. Needed where `crypto.randomUUID` is missing, as in Hermes. */
  newId?: () => string;
}

function platformIds(): () => string {
  const { crypto } = globalThis as { crypto?: { randomUUID?: () => string } };
  if (typeof crypto?.randomUUID !== 'function') {
    throw new Error('openStore: this platform has no crypto.randomUUID, so pass `newId`');
  }
  return () => (crypto as { randomUUID: () => string }).randomUUID();
}

async function upgrade(db: SqlDb): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  const version = row?.user_version ?? 0;
  if (version > MIGRATIONS.length) {
    throw new Error(
      `openStore: the scoring database (version ${version}) was made by a newer version of the app`,
    );
  }
  for (const [i, sql] of MIGRATIONS.entries()) {
    if (i < version) continue;
    await db.withTransactionAsync(async () => {
      await db.execAsync(sql);
      await db.execAsync(`PRAGMA user_version = ${i + 1}`);
    });
  }
}

const toOp = (row: { op: string }) => JSON.parse(row.op) as ScoringOp;

const toStoredPack = (row: MatchRow): StoredPack => ({
  // An earlier version kept the squads in `info`.
  ...UNKNOWN,
  ...OLDER_MATCH,
  ...(JSON.parse(row.info) as Omit<ScoringPack, 'state' | keyof Own>),
  ...(row.own === null ? {} : (JSON.parse(row.own) as Own)),
  state: { ...OLDER, ...(JSON.parse(row.state) as ScoringState) },
  orgId: row.org_id,
  serverAheadMs: Math.round((row.min_ahead + row.max_ahead) / 2),
});

/**
 * Opens the phone's scoring database, and makes or upgrades its tables. Open it once, on a
 * connection that nothing else writes to: see `queued`.
 */
export async function openStore(db: SqlDb, options: StoreOptions = {}): Promise<ScoringStore> {
  const newId = options.newId ?? platformIds();
  const clock = options.now ?? Date.now;
  const now = () => Math.floor(clock());
  await upgrade(db);
  // A saved goal must survive the battery running out, whatever SQLite was built to do.
  await db.execAsync('PRAGMA synchronous = FULL');

  /**
   * `withTransactionAsync` does not keep others out: whatever is sent on the same connection
   * while it is open becomes part of it, and is lost if it rolls back. So everything the store
   * does waits for what came before it. Reads too, or they could see half a transaction.
   */
  let last: Promise<unknown> = Promise.resolve();
  function queued<T>(task: () => Promise<T>): Promise<T> {
    const result = last.then(task);
    last = result.catch(() => undefined);
    return result;
  }
  const write = (task: () => Promise<void>) => queued(() => db.withTransactionAsync(task));
  const all = <T>(sql: string, ...params: SqlValue[]) =>
    queued(() => db.getAllAsync<T>(sql, params));
  const first = <T>(sql: string, ...params: SqlValue[]) =>
    queued(() => db.getFirstAsync<T>(sql, params));

  /**
   * Narrows down how far the server's clock is ahead of the phone's. The server read its clock
   * somewhere between the request and the answer, so each exchange gives a range. What two
   * ranges share is nearer the truth than either; when they share nothing, the phone's clock
   * was changed in between and only the new one counts. States are kept in the server's time and
   * converted when read, so whatever is learnt here corrects the older ones too.
   *
   * Call it in a transaction.
   */
  async function learnServerTime(state: ScoringState, times: RequestTimes): Promise<void> {
    const serverNow = Date.parse(state.serverNow);
    // An answer from before its question: the clock was set back meanwhile, so only the
    // later reading, that of the answer, is in the clock's present time.
    const sentAt = Math.min(times.sentAt, times.receivedAt);
    let min = serverNow - times.receivedAt;
    let max = serverNow - sentAt;
    const known = await db.getFirstAsync<{ min_ahead: number; max_ahead: number }>(
      'SELECT min_ahead, max_ahead FROM server_clock',
      [],
    );
    if (known && min <= known.max_ahead && known.min_ahead <= max) {
      min = Math.max(min, known.min_ahead);
      max = Math.min(max, known.max_ahead);
    }
    await db.runAsync(
      'INSERT OR REPLACE INTO server_clock (id, min_ahead, max_ahead) VALUES (1, ?, ?)',
      [min, max],
    );
  }

  /** Call it in a transaction. A phone's requests overlap, so answers may arrive out of order. */
  async function saveState(fixtureId: string, state: ScoringState): Promise<void> {
    const serverNow = Date.parse(state.serverNow);
    await db.runAsync(
      `UPDATE matches SET state = ?, revision = ?, state_at = ?
       WHERE fixture_id = ? AND (revision < ? OR (revision = ? AND state_at <= ?))`,
      [
        JSON.stringify(state),
        state.revision,
        serverNow,
        fixtureId,
        state.revision,
        state.revision,
        serverNow,
      ],
    );
  }

  /** If this accepted operation is a finish, those refused before it no longer matter. */
  async function dropRefusedFinishes(fixtureId: string, opId: string): Promise<void> {
    const accepted = await db.getFirstAsync<{ seq: number; op: string }>(
      'SELECT seq, op FROM ops WHERE op_id = ? AND fixture_id = ?',
      [opId, fixtureId],
    );
    if (!accepted || toOp(accepted).kind !== 'finish') return;
    const refused = await db.getAllAsync<{ seq: number; op: string }>(
      'SELECT seq, op FROM problems WHERE fixture_id = ? AND seq < ?',
      [fixtureId, accepted.seq],
    );
    for (const row of refused) {
      if (toOp(row).kind === 'finish') {
        await db.runAsync('DELETE FROM problems WHERE seq = ?', [row.seq]);
      }
    }
  }

  /** Whether this operation is for the phone that runs the clock. */
  async function isOfClock(fixtureId: string, opId: string): Promise<boolean> {
    const row = await db.getFirstAsync<{ op: string }>(
      'SELECT op FROM ops WHERE op_id = ? AND fixture_id = ?',
      [opId, fixtureId],
    );
    return row !== null && needsClock(toOp(row));
  }

  /** Call it in a transaction. */
  async function settleOne(fixtureId: string, result: SyncOpResult, at: number): Promise<void> {
    const { opId, outcome, error } = result;
    if (outcome === 'rejected') {
      await db.runAsync(
        `INSERT INTO problems (seq, op_id, user_id, org_id, fixture_id, op, error, rejected_at)
         SELECT seq, op_id, user_id, org_id, fixture_id, op, ?, ?
         FROM ops WHERE op_id = ? AND fixture_id = ?`,
        [error ?? 'errors.unknown', at, opId, fixtureId],
      );
    } else if (outcome === 'applied' || outcome === 'duplicate') {
      await dropRefusedFinishes(fixtureId, opId);
    } else if (outcome !== 'taken' || !(await isOfClock(fixtureId, opId))) {
      return;
    }
    await db.runAsync('DELETE FROM ops WHERE op_id = ? AND fixture_id = ?', [opId, fixtureId]);
  }

  async function addAll(
    userId: string,
    fixtureId: string,
    ops: readonly NewOp[],
  ): Promise<ScoringOp[]> {
    // The time and the content of this moment, however long the queue is.
    const at = now();
    const added = ops.map((op) => ({ ...op, opId: newId(), at: op.at ?? at }) as ScoringOp);
    const rows = added.map((op) => ({ opId: op.opId, json: JSON.stringify(op) }));
    await write(async () => {
      const match = await db.getFirstAsync<{ org_id: string }>(
        'SELECT org_id FROM matches WHERE fixture_id = ?',
        [fixtureId],
      );
      if (!match) throw new Error(`ScoringStore.add: match ${fixtureId} is not saved here`);
      for (const { opId, json } of rows) {
        await db.runAsync(
          'INSERT INTO ops (op_id, user_id, org_id, fixture_id, op) VALUES (?, ?, ?, ?, ?)',
          [opId, userId, match.org_id, fixtureId, json],
        );
      }
      await db.runAsync('UPDATE matches SET touched_at = ? WHERE fixture_id = ?', [at, fixtureId]);
    });
    return rows.map(({ json }) => JSON.parse(json) as ScoringOp);
  }

  return {
    savePack(userId, orgId, pack, times) {
      const at = now();
      const { state, squads, mySides, teamSides, everyTeam, byCode, ...info } = pack;
      const own: Own = { squads, mySides, teamSides, everyTeam, byCode };
      const ownJson = JSON.stringify(own);
      const fixtureId = pack.fixture.id;
      const infoJson = JSON.stringify(info);
      const stateJson = JSON.stringify(state);
      const serverNow = Date.parse(state.serverNow);
      return write(async () => {
        await db.runAsync(
          `INSERT INTO matches (fixture_id, org_id, info, info_at, state, revision, state_at,
             touched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (fixture_id) DO NOTHING`,
          [fixtureId, orgId, infoJson, serverNow, stateJson, state.revision, serverNow, at],
        );
        await db.runAsync(
          'UPDATE matches SET info = ?, info_at = ? WHERE fixture_id = ? AND info_at <= ?',
          [infoJson, serverNow, fixtureId, serverNow],
        );
        await saveState(fixtureId, state);
        await learnServerTime(state, times);
        await db.runAsync('UPDATE matches SET touched_at = ? WHERE fixture_id = ?', [
          at,
          fixtureId,
        ]);
        await db.runAsync('INSERT OR IGNORE INTO match_users (user_id, fixture_id) VALUES (?, ?)', [
          userId,
          fixtureId,
        ]);
        await db.runAsync(
          `UPDATE match_users SET own = ?, own_at = ?
           WHERE user_id = ? AND fixture_id = ? AND own_at <= ?`,
          [ownJson, serverNow, userId, fixtureId, serverNow],
        );
      });
    },

    async pack(fixtureId, userId) {
      const row = await first<MatchRow>(
        `${SELECT_MATCH} WHERE m.fixture_id = ?`,
        userId,
        fixtureId,
      );
      return row && toStoredPack(row);
    },

    async packs(userId) {
      const rows = await all<MatchRow>(
        `${SELECT_MATCH} WHERE u.user_id IS NOT NULL ORDER BY m.fixture_id`,
        userId,
      );
      const kickoff = (p: StoredPack) => Date.parse(p.fixture.kickoffAt);
      return rows.map(toStoredPack).sort((a, b) => kickoff(a) - kickoff(b));
    },

    add: async (userId, fixtureId, op) => (await addAll(userId, fixtureId, [op]))[0] as ScoringOp,
    addAll,

    async pending(fixtureId, userId) {
      const rows = await (userId === undefined
        ? all<{ op: string }>('SELECT op FROM ops WHERE fixture_id = ? ORDER BY seq', fixtureId)
        : all<{ op: string }>(
            'SELECT op FROM ops WHERE fixture_id = ? AND user_id = ? ORDER BY seq',
            fixtureId,
            userId,
          ));
      return rows.map(toOp);
    },

    settle(fixtureId, results, state, times) {
      const at = now();
      return write(async () => {
        for (const result of results) await settleOne(fixtureId, result, at);
        if (state) {
          await saveState(fixtureId, state);
          await learnServerTime(state, times);
        }
        await db.runAsync('UPDATE matches SET touched_at = ? WHERE fixture_id = ?', [
          at,
          fixtureId,
        ]);
      });
    },

    async problems(fixtureId) {
      const rows = await all<ProblemRow>(
        'SELECT * FROM problems WHERE fixture_id = ? ORDER BY seq',
        fixtureId,
      );
      return rows.map((r): Problem => ({
        opId: r.op_id,
        userId: r.user_id,
        orgId: r.org_id,
        fixtureId: r.fixture_id,
        op: toOp(r),
        error: r.error,
        rejectedAt: r.rejected_at,
      }));
    },

    dismissProblem(opId) {
      return write(async () => {
        await db.runAsync('DELETE FROM problems WHERE op_id = ?', [opId]);
      });
    },

    async unsentCount(userId) {
      const row = await first<{ n: number }>(
        'SELECT COUNT(*) AS n FROM ops WHERE user_id = ?',
        userId,
      );
      return row?.n ?? 0;
    },

    discardUnsent(userId) {
      return write(async () => {
        await db.runAsync('DELETE FROM ops WHERE user_id = ?', [userId]);
      });
    },

    discardSide(userId, fixtureId, side) {
      return write(async () => {
        const row = await db.getFirstAsync<MatchRow>(`${SELECT_MATCH} WHERE m.fixture_id = ?`, [
          userId,
          fixtureId,
        ]);
        if (!row) return;
        const pack = toStoredPack(row);
        const read = async (sql: string, ...params: SqlValue[]) =>
          (await db.getAllAsync<{ op: string }>(sql, params)).map(toOp);
        const all = await read(
          `SELECT op FROM ops WHERE fixture_id = ?
           UNION ALL SELECT op FROM problems WHERE fixture_id = ?`,
          fixtureId,
          fixtureId,
        );
        const own = await read(
          'SELECT op FROM ops WHERE fixture_id = ? AND user_id = ? ORDER BY seq',
          fixtureId,
          userId,
        );
        const gone = withDependents(own, (op) => sidesOfOp(pack, op, all).includes(side));
        for (const opId of gone) await db.runAsync('DELETE FROM ops WHERE op_id = ?', [opId]);
      });
    },

    discardSignOffs(userId, fixtureId) {
      return write(async () => {
        const rows = await db.getAllAsync<{ op: string }>(
          'SELECT op FROM ops WHERE fixture_id = ? AND user_id = ?',
          [fixtureId, userId],
        );
        for (const { kind, opId } of rows.map(toOp)) {
          if (kind === 'signOff') await db.runAsync('DELETE FROM ops WHERE op_id = ?', [opId]);
        }
      });
    },

    discardMatch(userId, fixtureId) {
      return write(async () => {
        await db.runAsync('DELETE FROM ops WHERE user_id = ? AND fixture_id = ?', [
          userId,
          fixtureId,
        ]);
      });
    },

    async sides(userId, fixtureId) {
      const row = await first<{ sides: string }>(
        'SELECT sides FROM match_sides WHERE user_id = ? AND fixture_id = ?',
        userId,
        fixtureId,
      );
      return row && (JSON.parse(row.sides) as SideKey[]);
    },

    setSides(userId, fixtureId, sides) {
      const json = JSON.stringify(inOrder(sides));
      return write(async () => {
        await db.runAsync(
          'INSERT OR REPLACE INTO match_sides (user_id, fixture_id, sides) VALUES (?, ?, ?)',
          [userId, fixtureId, json],
        );
      });
    },

    async localClock(fixtureId) {
      const row = await first<{ clock: string }>(
        'SELECT clock FROM local_clock WHERE fixture_id = ?',
        fixtureId,
      );
      return row && (JSON.parse(row.clock) as ClockState);
    },

    setLocalClock(fixtureId, clock) {
      const json = clock && JSON.stringify(clock);
      return write(async () => {
        await db.runAsync('DELETE FROM local_clock WHERE fixture_id = ?', [fixtureId]);
        if (json === null) return;
        await db.runAsync('INSERT INTO local_clock (fixture_id, clock) VALUES (?, ?)', [
          fixtureId,
          json,
        ]);
      });
    },

    purge(userId, olderThanDays) {
      const before = now() - olderThanDays * DAY_MS;
      return write(async () => {
        await db.runAsync(
          `DELETE FROM match_users WHERE user_id = COALESCE(?, user_id) AND fixture_id IN (
             SELECT fixture_id FROM matches WHERE touched_at < ?
               AND fixture_id NOT IN (SELECT fixture_id FROM ops)
               AND fixture_id NOT IN (SELECT fixture_id FROM problems))`,
          [userId, before],
        );
        // What another user of the phone still has in their list stays.
        await db.runAsync(
          'DELETE FROM matches WHERE fixture_id NOT IN (SELECT fixture_id FROM match_users)',
          [],
        );
        for (const table of ['match_sides', 'local_clock']) {
          await db.runAsync(
            `DELETE FROM ${table} WHERE fixture_id NOT IN (SELECT fixture_id FROM matches)`,
            [],
          );
        }
      });
    },
  };
}
