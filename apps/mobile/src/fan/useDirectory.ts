import type { Page, PublicDirectoryItem } from '@ss/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { noAnswer } from '@/api/http';
import { useFan } from '@/AppProvider';
import { isSlug } from './ids';

/** The server takes no longer one. */
export const MAX_QUERY = 100;
const PAUSE_MS = 300;

interface Found {
  /** What was searched for. Null until there is an answer. */
  query: string | null;
  items: PublicDirectoryItem[];
  cursor: string | null;
  state: 'idle' | 'loading' | 'failed';
}

function checked(page: Page<PublicDirectoryItem>): Page<PublicDirectoryItem> {
  if (!Array.isArray(page?.items)) throw noAnswer();
  const items = page.items.filter((item) => isSlug(item?.slug) && typeof item.name === 'string');
  return { items, nextCursor: page.nextCursor ?? null };
}

/** Searches the public clubs and leagues while somebody types, page by page. */
export function useDirectory(text: string) {
  const { directory, onWake } = useFan();
  const query = text.slice(0, MAX_QUERY).trim();
  const [found, setFound] = useState<Found>({
    query: null,
    items: [],
    cursor: null,
    state: 'loading',
  });
  /** The latest question; the answer to an earlier one is out of date. */
  const turn = useRef(0);

  const ask = useCallback(
    async (q: string, cursor: string | null) => {
      const own = ++turn.current;
      setFound((before) => ({ ...before, state: 'loading' }));
      try {
        const page = checked(
          await directory({ ...(q && { q }), ...(cursor !== null && { cursor }) }),
        );
        if (turn.current !== own) return;
        setFound((before) => {
          const old = cursor === null ? [] : before.items;
          const items = page.items.filter((item) => !old.some(({ slug }) => slug === item.slug));
          return {
            query: q,
            items: [...old, ...items],
            cursor: page.nextCursor,
            state: 'idle',
          };
        });
      } catch {
        if (turn.current === own) setFound((before) => ({ ...before, state: 'failed' }));
      }
    },
    [directory],
  );

  const first = useRef(true);
  useEffect(() => {
    // What was asked before is not wanted any more.
    turn.current += 1;
    const wait = first.current ? 0 : PAUSE_MS;
    first.current = false;
    if (wait === 0) {
      void ask(query, null);
      return;
    }
    const timer = setTimeout(() => void ask(query, null), wait);
    return () => clearTimeout(timer);
  }, [query, ask]);

  const { state, cursor } = found;
  /** Whether the list is what was typed last. */
  const current = found.query === query;
  const retry = useCallback(() => {
    void ask(query, current ? cursor : null);
  }, [ask, query, current, cursor]);
  useEffect(
    () =>
      onWake(() => {
        if (state === 'failed') retry();
      }),
    [onWake, state, retry],
  );

  return {
    ...found,
    query,
    current,
    more() {
      // One that failed is only tried again when asked to.
      if (current && state === 'idle' && cursor !== null) void ask(query, cursor);
    },
    retry,
    refresh: () => void ask(query, null),
  };
}
