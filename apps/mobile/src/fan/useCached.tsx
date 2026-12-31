import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useFan } from '@/AppProvider';
import type { Failure, How } from './data';
import { useRetry } from './useRetry';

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
 * connection returns, unless that was just now; and by itself while it fails. A null key asks for nothing.
 */
export function useCached<T>(key: string | null, load: () => Promise<T>): Cached<T> {
  const { data, onWake } = useFan();
  const entry = useSyncExternalStore(data.subscribe, () => data.entry<T>(key ?? ''));
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  const ask = useCallback(
    async (how: How) => {
      if (key !== null) await data.load(key, () => latest.current(), how);
    },
    [data, key],
  );
  useFocusEffect(
    useCallback(() => {
      void ask('stale');
      return onWake((why) => {
        // What has not failed is live, or as good as before.
        if (why !== 'server') void ask('retry');
      });
    }, [ask, onWake]),
  );
  useRetry(
    entry.failure === 'unreachable',
    useCallback(() => ask('retry'), [ask]),
  );
  return useMemo(
    () => ({
      data: entry.data,
      staleSince:
        entry.failure === 'unreachable' && entry.data !== null && entry.at !== null
          ? new Date(entry.at)
          : null,
      refresh: () => void ask('pull'),
      failure: entry.failure,
      loading: entry.loading,
    }),
    [entry, ask],
  );
}
