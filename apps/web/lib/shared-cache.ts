import 'server-only';
import { publicCacheSeconds } from './env';

/** A value, and for how many whole seconds it has been kept. */
export interface Kept<T> {
  value: T;
  age: number;
}

interface Store {
  /** By key, oldest first. Times in milliseconds. */
  kept: Map<string, { value: unknown; askedAt: number; expiresAt: number }>;
  /** One load per key at a time; everyone who asks meanwhile gets its result. */
  pending: Map<string, Promise<unknown>>;
}

/** On `globalThis`, so that middleware and pages, which are bundled separately, share it. */
const STORES = Symbol.for('ss.web.sharedCache');
const holder = globalThis as unknown as Record<typeof STORES, Map<string, Store> | undefined>;
const stores = (holder[STORES] ??= new Map());

/** For tests. */
export function clearSharedCaches(): void {
  for (const { kept, pending } of stores.values()) {
    kept.clear();
    pending.clear();
  }
}

/**
 * Keeps at most `max` values for PUBLIC_CACHE_SECONDS from the moment they were
 * asked for, and never gives them out after that. What `good` refuses is not kept.
 */
export function sharedCache<T>(name: string, max: number, good: (value: T) => boolean) {
  const store: Store = stores.get(name) ?? { kept: new Map(), pending: new Map() };
  stores.set(name, store);
  const { kept } = store;
  const pending = store.pending as Map<string, Promise<T>>;

  function keep(key: string, value: T, askedAt: number, expiresAt: number): void {
    const now = Date.now();
    if (expiresAt <= now) return;
    kept.delete(key);
    if (kept.size >= max) {
      for (const [other, entry] of kept) if (entry.expiresAt <= now) kept.delete(other);
    }
    for (const oldest of kept.keys()) {
      if (kept.size < max) break;
      kept.delete(oldest);
    }
    kept.set(key, { value, askedAt, expiresAt });
  }

  async function ask(key: string, load: () => Promise<T>): Promise<T> {
    const askedAt = Date.now();
    const expiresAt = askedAt + publicCacheSeconds() * 1000;
    const value = await load();
    if (good(value)) keep(key, value, askedAt, expiresAt);
    return value;
  }

  return async (key: string, load: () => Promise<T>): Promise<Kept<T>> => {
    const known = kept.get(key);
    const now = Date.now();
    if (known && known.expiresAt > now) {
      return { value: known.value as T, age: Math.floor((now - known.askedAt) / 1000) };
    }
    let request = pending.get(key);
    if (!request) {
      request = ask(key, load).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return { value: await request, age: 0 };
  };
}
