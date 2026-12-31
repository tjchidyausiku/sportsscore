import type { Page } from '@ss/sdk';
import { useCallback, useMemo, useRef, useState } from 'react';
import { noAnswer } from '@/api/http';
import { fits } from './shapes';
import { useCached, type Cached } from './useCached';

export interface Pages<T> {
  items: T[];
  first: Cached<Page<T>>;
  /** Of the page after those that are there. */
  more: 'none' | 'idle' | 'loading' | 'failed';
  loadMore(): void;
  /** Asks for the list anew, from its start. */
  refresh(): void;
}

interface Rest<T> {
  key: string | null;
  items: T[];
  /** Undefined until a further page was received. */
  cursor?: string | null;
  state: 'idle' | 'loading' | 'failed';
}

/**
 * A list that comes in pages: the first is kept on the phone, further ones only while the page
 * is open. An item that moved from one to the other meanwhile shows once.
 */
export function usePages<T>(
  key: string | null,
  load: (cursor?: string) => Promise<Page<T>>,
  idOf: (item: T) => string,
): Pages<T> {
  const first = useCached<Page<T>>(key, load);
  const none: Rest<T> = { key, items: [], state: 'idle' };
  const [held, setHeld] = useState(none);
  const rest = held.key === key ? held : none;
  /** The latest question; an answer to another one is late. */
  const turn = useRef(0);
  const cursor = rest.cursor === undefined ? (first.data?.nextCursor ?? null) : rest.cursor;

  async function loadMore(): Promise<void> {
    if (key === null || cursor === null || rest.state === 'loading') return;
    const own = ++turn.current;
    setHeld({ ...rest, state: 'loading' });
    try {
      const page = await load(cursor);
      if (!fits(key, page)) throw noAnswer();
      if (turn.current !== own) return;
      const items = [...rest.items, ...page.items];
      setHeld({ key, items, cursor: page.nextCursor, state: 'idle' });
    } catch {
      if (turn.current === own) setHeld({ ...rest, state: 'failed' });
    }
  }

  const { refresh: again } = first;
  const refresh = useCallback(() => {
    turn.current += 1;
    setHeld({ key, items: [], state: 'idle' });
    again();
  }, [key, again]);
  const items = useMemo(() => {
    const seen = new Map<string, T>();
    for (const item of [...(first.data?.items ?? []), ...rest.items]) {
      if (!seen.has(idOf(item))) seen.set(idOf(item), item);
    }
    return [...seen.values()];
  }, [first.data, rest.items, idOf]);

  return {
    items,
    first,
    more: cursor === null ? 'none' : rest.state,
    loadMore: () => void loadMore(),
    refresh,
  };
}
