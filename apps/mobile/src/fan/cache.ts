import type { SqlDb } from '@ss/scoring';
import { kindOf, slugOf, type Kind } from './keys';

/** How much is kept at most: rows, and characters of all of them together. */
export const MAX_ROWS = 400;
export const MAX_CHARS = 6_000_000;
/** A single answer larger than this is not worth the room. */
const MAX_ROW_CHARS = MAX_CHARS / 4;
/** What nobody looked at for so long is deleted: it can hold names. */
const MAX_UNUSED_MS = 30 * 24 * 60 * 60_000;

/** Home needs these of an organisation; they are the last to go. */
const HOME: readonly Kind[] = ['site', 'competitions', 'fixtures'];

export interface Row {
  value: unknown;
  /** When it was asked for, by the phone's clock. */
  at: number;
}

/** Whether a date can be made of it. */
const isTime = (at: unknown): boolean =>
  typeof at === 'number' && !Number.isNaN(new Date(at).getTime());

/** The last answers of the public API, for when there is no connection. */
export interface FanCache {
  /** Null for none, a damaged one, or a database that fails. */
  read(key: string): Promise<Row | null>;
  /** Never rejects, like all that follow: what is lost can be fetched again. */
  write(key: string, value: unknown, at: number): Promise<void>;
  remove(key: string): Promise<void>;
  /** All of an organisation, or only some kinds that were asked for before a time. */
  removeSite(slug: string, only?: { kinds: readonly Kind[]; before: number }): Promise<void>;
  /** Everything. Rejects when the phone cannot. */
  clear(): Promise<void>;
}

/** `followed` gives the organisations of which something is followed. */
export async function openFanCache(
  db: SqlDb,
  followed: () => ReadonlySet<string>,
): Promise<FanCache> {
  await db.execAsync(
    // The first builds kept players in the lists of matches, under the older name.
    `DROP TABLE IF EXISTS fan_cache;
    CREATE TABLE IF NOT EXISTS fan_answers (
      key TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, slug TEXT NOT NULL, value TEXT NOT NULL,
      size INTEGER NOT NULL, at INTEGER NOT NULL, used INTEGER NOT NULL
    )`,
  );
  // In the order of the calls: what is deleted must not be written again by an earlier one.
  let last: Promise<unknown> = Promise.resolve();
  function queued<T>(task: () => Promise<T>, otherwise: T): Promise<T> {
    const result = last.then(task).catch(() => otherwise);
    last = result;
    return result;
  }

  async function trim(): Promise<void> {
    const sum = await db.getFirstAsync<{ rows: number; chars: number }>(
      'SELECT COUNT(*) AS rows, SUM(size) AS chars FROM fan_answers',
      [],
    );
    let { rows = 0, chars = 0 } = sum ?? {};
    if (rows <= MAX_ROWS && chars <= MAX_CHARS) return;
    const slugs = followed();
    const all = await db.getAllAsync<{ key: string; kind: Kind; slug: string; size: number }>(
      'SELECT key, kind, slug, size FROM fan_answers ORDER BY used, key',
      [],
    );
    const worth = (row: { kind: Kind; slug: string }): number =>
      !slugs.has(row.slug) ? 0 : HOME.includes(row.kind) ? 2 : 1;
    // Sorting keeps the order of use within each.
    for (const { key, size } of all.sort((a, b) => worth(a) - worth(b))) {
      if (rows <= MAX_ROWS && chars <= MAX_CHARS) return;
      await db.runAsync('DELETE FROM fan_answers WHERE key = ?', [key]);
      rows -= 1;
      chars -= size;
    }
  }

  void queued(async () => {
    await db.runAsync('DELETE FROM fan_answers WHERE used < ?', [Date.now() - MAX_UNUSED_MS]);
  }, undefined);

  return {
    read: (key) =>
      queued(async () => {
        const row = await db.getFirstAsync<{ value: string; at: number }>(
          'SELECT value, at FROM fan_answers WHERE key = ?',
          [key],
        );
        if (!row || !isTime(row.at)) return null;
        const value: unknown = JSON.parse(row.value);
        await db.runAsync('UPDATE fan_answers SET used = ? WHERE key = ?', [Date.now(), key]);
        return { value, at: row.at };
      }, null),
    write: (key, value, at) =>
      queued(async () => {
        const text = JSON.stringify(value);
        if (text.length > MAX_ROW_CHARS) {
          // An older one would come back as if it were the last.
          await db.runAsync('DELETE FROM fan_answers WHERE key = ?', [key]);
          return;
        }
        await db.runAsync(
          `INSERT OR REPLACE INTO fan_answers (key, kind, slug, value, size, at, used)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [key, kindOf(key), slugOf(key), text, text.length, at, Date.now()],
        );
        await trim();
      }, undefined),
    remove: (key) =>
      queued(async () => {
        await db.runAsync('DELETE FROM fan_answers WHERE key = ?', [key]);
      }, undefined),
    clear() {
      const result = last.then(() => db.runAsync('DELETE FROM fan_answers', []));
      last = result.catch(() => {});
      return result.then(() => {});
    },
    removeSite: (slug, only) =>
      queued(async () => {
        if (!only) {
          await db.runAsync('DELETE FROM fan_answers WHERE slug = ?', [slug]);
          return;
        }
        const marks = only.kinds.map(() => '?').join(', ');
        await db.runAsync(
          `DELETE FROM fan_answers WHERE slug = ? AND at < ? AND kind IN (${marks})`,
          [slug, only.before, ...only.kinds],
        );
      }, undefined),
  };
}
