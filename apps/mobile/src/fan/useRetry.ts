import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { useFan } from '@/AppProvider';

/** The first pause; each further one is twice as long. */
const PAUSE_MS = 10_000;
const MAX_PAUSE_MS = 120_000;
/** Many phones hear at the same moment that the server is back. */
const SPREAD_MS = 3000;
/** Many phones share an address, and with it the limit of requests. */
const QUIET_SPREAD_MS = 10_000;

function pause(tries: number, quietFor: number): number {
  const wait = Math.min(PAUSE_MS * 2 ** tries, MAX_PAUSE_MS) * (0.75 + Math.random() / 2);
  return quietFor > 0 ? Math.max(wait, quietFor + Math.random() * QUIET_SPREAD_MS) : wait;
}

/**
 * Tries again by itself while something on the page has `failed`: after growing pauses, or soon
 * after the server is back. Only while the page is on screen and the app in front. `ask`
 * resolves when it has an answer or failed again; pass a stable function.
 */
export function useRetry(failed: boolean, ask: () => Promise<void>): void {
  const { data, inFront, onWake } = useFan();
  useFocusEffect(
    useCallback(() => {
      if (!failed) return;
      let tries = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let gone = false;
      const plan = (wait: number): void => {
        clearTimeout(timer);
        if (!gone) timer = setTimeout(() => void go(), wait);
      };
      async function go(): Promise<void> {
        // Coming to the front starts it again.
        if (!inFront()) return;
        tries += 1;
        await ask();
        plan(pause(tries, data.quietFor()));
      }
      plan(pause(0, data.quietFor()));
      const forget = onWake((why) => {
        if (why === 'server') {
          plan(data.quietFor() + Math.random() * SPREAD_MS);
          return;
        }
        // The page itself asks at once then.
        tries = 0;
        plan(pause(0, data.quietFor()));
      });
      return () => {
        gone = true;
        clearTimeout(timer);
        forget();
      };
    }, [failed, ask, data, inFront, onWake]),
  );
}
