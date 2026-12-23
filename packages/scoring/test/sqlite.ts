import { createRequire } from 'node:module';
import type { DatabaseSync as Database } from 'node:sqlite';
import type { SqlDb, SqlValue } from '../src';

// Vite does not know `node:sqlite` as a built-in module yet, so Node itself loads it.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: typeof Database;
};

export interface TestDb extends SqlDb {
  close(): void;
  /** Makes the next statement that contains this text fail, as a full disk would. */
  failOn(text: string): void;
}

/**
 * expo-sqlite's async database over `node:sqlite`. As there, every call lets others in
 * before it runs, and a transaction does not keep other calls on the connection out.
 */
export function openDb(path = ':memory:'): TestDb {
  const db = new DatabaseSync(path);
  let failing: string | null = null;
  const turn = async (source: string) => {
    await new Promise((resolve) => setImmediate(resolve));
    if (failing !== null && source.includes(failing)) {
      failing = null;
      throw new Error('database or disk is full');
    }
  };
  const self: TestDb = {
    async execAsync(source) {
      await turn(source);
      db.exec(source);
    },
    async runAsync(source: string, params: SqlValue[]) {
      await turn(source);
      return db.prepare(source).run(...params);
    },
    async getFirstAsync<T>(source: string, params: SqlValue[]) {
      await turn(source);
      return (db.prepare(source).get(...params) ?? null) as T | null;
    },
    async getAllAsync<T>(source: string, params: SqlValue[]) {
      await turn(source);
      return db.prepare(source).all(...params) as T[];
    },
    async withTransactionAsync(task) {
      await self.execAsync('BEGIN');
      try {
        await task();
        await self.execAsync('COMMIT');
      } catch (err) {
        await self.execAsync('ROLLBACK');
        throw err;
      }
    },
    close: () => db.close(),
    failOn(text) {
      failing = text;
    },
  };
  return self;
}
