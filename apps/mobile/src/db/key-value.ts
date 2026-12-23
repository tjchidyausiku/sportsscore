import type { SqlDb } from '@ss/scoring';

/** Small things the app remembers. Not for tokens: those are in SecureStore only. */
export interface KeyValue {
  get<T>(key: Key): Promise<T | null>;
  set(key: Key, value: unknown): Promise<void>;
  remove(...keys: Key[]): Promise<void>;
}

/**
 * - `deviceId`: this phone's id for scoring; for good.
 * - `language`: the choice in Settings.
 * - `profile`: who is signed in, and their organisations.
 * - `matches`: the last match list.
 * - `expired`: the server ended the session, and what was unsent then.
 */
export type Key = 'deviceId' | 'language' | 'profile' | 'matches' | 'expired';

export async function openKeyValue(db: SqlDb): Promise<KeyValue> {
  await db.execAsync(
    'CREATE TABLE IF NOT EXISTS key_value (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
  );
  return {
    async get<T>(key: Key) {
      const row = await db.getFirstAsync<{ value: string }>(
        'SELECT value FROM key_value WHERE key = ?',
        [key],
      );
      return row && (JSON.parse(row.value) as T);
    },
    async set(key, value) {
      await db.runAsync('INSERT OR REPLACE INTO key_value (key, value) VALUES (?, ?)', [
        key,
        JSON.stringify(value),
      ]);
    },
    async remove(...keys) {
      for (const key of keys) await db.runAsync('DELETE FROM key_value WHERE key = ?', [key]);
    },
  };
}
