import type { SqlDb } from '@ss/scoring';

/** Small things the app remembers. Not for tokens: those are in SecureStore only. */
export interface KeyValue {
  /** A damaged value counts as none: everything here can be made or fetched again. */
  get<T>(key: Key): Promise<T | null>;
  set(key: Key, value: unknown): Promise<void>;
  remove(...keys: Key[]): Promise<void>;
}

/**
 * - `deviceId`: this phone's id for scoring, as long as it is this phone: see `openPhoneId`.
 * - `deviceMarked`: whether SecureStore was given that id.
 * - `language`: the choice in Settings.
 * - `profile`: who is signed in, and their organisations.
 * - `matches`: the last match list.
 * - `pictures`: the files of the result pictures made since the app started.
 * - `follows`: what this phone follows, and whether the server has it.
 * - `push`: whether this phone is notified, and what the server knows of that.
 * - `erase`: how far "Delete my data" got, while it is not finished.
 * - `expired`: whose session ended without them asking, and what was unsent then.
 */
export type Key =
  | 'deviceId'
  | 'deviceMarked'
  | 'language'
  | 'profile'
  | 'matches'
  | 'pictures'
  | 'follows'
  | 'push'
  | 'erase'
  | 'expired';

export async function openKeyValue(db: SqlDb): Promise<KeyValue> {
  await db.execAsync(
    'CREATE TABLE IF NOT EXISTS key_value (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
  );
  // In the order of the calls, so that a sign-out has the last word.
  let last: Promise<unknown> = Promise.resolve();
  function queued<T>(task: () => Promise<T>): Promise<T> {
    const result = last.then(task);
    last = result.catch(() => undefined);
    return result;
  }
  return {
    async get<T>(key: Key) {
      const row = await queued(() =>
        db.getFirstAsync<{ value: string }>('SELECT value FROM key_value WHERE key = ?', [key]),
      );
      try {
        return row && (JSON.parse(row.value) as T);
      } catch {
        return null;
      }
    },
    async set(key, value) {
      const row = [key, JSON.stringify(value)];
      await queued(() =>
        db.runAsync('INSERT OR REPLACE INTO key_value (key, value) VALUES (?, ?)', row),
      );
    },
    async remove(...keys) {
      const marks = keys.map(() => '?').join(', ');
      await queued(() => db.runAsync(`DELETE FROM key_value WHERE key IN (${marks})`, keys));
    },
  };
}
