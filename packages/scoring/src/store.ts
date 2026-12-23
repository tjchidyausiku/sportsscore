import type { ScoringOp, ScoringPack, ScoringState, SyncOpResult } from '@ss/sdk';
import type { NewOp, Problem, ScoringStore, SqlDb, SqlValue, StoredPack } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One entry per version of the schema, each run once. Never change one that has been
 * released: add another.
 *
 * `matches.info` is the pack without its state. `info_at` and `state_at` are the server's
 * times of the answers they came from; `received_at` and `touched_at` are the phone's.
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
     received_at INTEGER NOT NULL,
     touched_at INTEGER NOT NULL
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
];

interface MatchRow {
  org_id: string;
  info: string;
  state: string;
  received_at: number;
}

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

const toStoredPack = (row: MatchRow): StoredPack => ({
  ...(JSON.parse(row.info) as Omit<ScoringPack, 'state'>),
  state: JSON.parse(row.state) as ScoringState,
  orgId: row.org_id,
  receivedAt: row.received_at,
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

  /** Call it in a transaction. A phone's requests overlap, so answers may arrive out of order. */
  async function saveState(fixtureId: string, state: ScoringState, at: number): Promise<void> {
    const serverNow = Date.parse(state.serverNow);
    await db.runAsync(
      `UPDATE matches SET state = ?, revision = ?, state_at = ?, received_at = ?
       WHERE fixture_id = ? AND (revision < ? OR (revision = ? AND state_at <= ?))`,
      [
        JSON.stringify(state),
        state.revision,
        serverNow,
        at,
        fixtureId,
        state.revision,
        state.revision,
        serverNow,
      ],
    );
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
    } else if (outcome !== 'applied' && outcome !== 'duplicate') {
      return;
    }
    await db.runAsync('DELETE FROM ops WHERE op_id = ? AND fixture_id = ?', [opId, fixtureId]);
  }

  return {
    savePack(userId, orgId, pack) {
      const at = now();
      const { state, ...info } = pack;
      const fixtureId = pack.fixture.id;
      const infoJson = JSON.stringify(info);
      const stateJson = JSON.stringify(state);
      const serverNow = Date.parse(state.serverNow);
      return write(async () => {
        await db.runAsync(
          `INSERT INTO matches (fixture_id, org_id, info, info_at, state, revision, state_at,
             received_at, touched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (fixture_id) DO NOTHING`,
          [fixtureId, orgId, infoJson, serverNow, stateJson, state.revision, serverNow, at, at],
        );
        await db.runAsync(
          'UPDATE matches SET info = ?, info_at = ? WHERE fixture_id = ? AND info_at <= ?',
          [infoJson, serverNow, fixtureId, serverNow],
        );
        await saveState(fixtureId, state, at);
        await db.runAsync('UPDATE matches SET touched_at = ? WHERE fixture_id = ?', [
          at,
          fixtureId,
        ]);
        await db.runAsync('INSERT OR IGNORE INTO match_users (user_id, fixture_id) VALUES (?, ?)', [
          userId,
          fixtureId,
        ]);
      });
    },

    async pack(fixtureId) {
      const row = await first<MatchRow>('SELECT * FROM matches WHERE fixture_id = ?', fixtureId);
      return row && toStoredPack(row);
    },

    async packs(userId) {
      const rows = await all<MatchRow>(
        `SELECT m.* FROM matches m JOIN match_users u ON u.fixture_id = m.fixture_id
         WHERE u.user_id = ? ORDER BY m.fixture_id`,
        userId,
      );
      const kickoff = (p: StoredPack) => Date.parse(p.fixture.kickoffAt);
      return rows.map(toStoredPack).sort((a, b) => kickoff(a) - kickoff(b));
    },

    async add(userId, fixtureId, op: NewOp) {
      // The time and the content of this moment, however long the queue is.
      const added = { ...op, opId: newId(), at: now() } as ScoringOp;
      const json = JSON.stringify(added);
      await write(async () => {
        const match = await db.getFirstAsync<{ org_id: string }>(
          'SELECT org_id FROM matches WHERE fixture_id = ?',
          [fixtureId],
        );
        if (!match) throw new Error(`ScoringStore.add: match ${fixtureId} is not saved here`);
        await db.runAsync(
          'INSERT INTO ops (op_id, user_id, org_id, fixture_id, op) VALUES (?, ?, ?, ?, ?)',
          [added.opId, userId, match.org_id, fixtureId, json],
        );
        await db.runAsync('UPDATE matches SET touched_at = ? WHERE fixture_id = ?', [
          added.at,
          fixtureId,
        ]);
      });
      return JSON.parse(json) as ScoringOp;
    },

    async pending(fixtureId, userId) {
      const rows = await (userId === undefined
        ? all<{ op: string }>('SELECT op FROM ops WHERE fixture_id = ? ORDER BY seq', fixtureId)
        : all<{ op: string }>(
            'SELECT op FROM ops WHERE fixture_id = ? AND user_id = ? ORDER BY seq',
            fixtureId,
            userId,
          ));
      return rows.map((r) => JSON.parse(r.op) as ScoringOp);
    },

    settle(fixtureId, results, state) {
      const at = now();
      return write(async () => {
        for (const result of results) await settleOne(fixtureId, result, at);
        if (state) await saveState(fixtureId, state, at);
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
        op: JSON.parse(r.op) as ScoringOp,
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

    purge(userId, olderThanDays) {
      const before = now() - olderThanDays * DAY_MS;
      return write(async () => {
        await db.runAsync(
          `DELETE FROM match_users WHERE user_id = ? AND fixture_id IN (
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
      });
    },
  };
}
