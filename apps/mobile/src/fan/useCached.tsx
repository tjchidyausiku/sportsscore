import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useFan } from '@/AppProvider';
import type { Failure, How } from './data';

export interface Cached<T> {
  data: T | null;
  /** From when the data is, once it could not be updated. */
  staleSince: Date | null;
  /** Asks now. */
  refresh(): void;
  /** Why the last try gave nothing. */
  failure: Failure | null;
  loading: boolean;
}

/**
 * What the phone kept under `key` (see keys.ts) at once, then what `load` gives. It is asked
 * for again when the page is opened again, when the app comes to the front and when the
 * connection returns, unless that was just now. A null key asks for nothing.
 */
export function useCached<T>(key: string | null, load: () => Promise<T>): Cached<T> {
  const { data, onWake } = useFan();
  const entry = useSyncExternalStore(data.subscribe, () => data.entry<T>(key ?? ''));
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  const ask = useCallback(
    (how: How) => {
      if (key !== null) void data.load(key, () => latest.current(), how);
    },
    [data, key],
  );
  useFocusEffect(
    useCallback(() => {
      ask('stale');
      return onWake(() => ask('stale'));
    }, [ask, onWake]),
  );
  return useMemo(
    () => ({
      data: entry.data,
      staleSince:
        entry.failure === 'unreachable' && entry.data !== null && entry.at !== null
          ? new Date(entry.at)
          : null,
      refresh: () => ask('pull'),
      failure: entry.failure,
      loading: entry.loading,
    }),
    [entry, ask],
  );
}
