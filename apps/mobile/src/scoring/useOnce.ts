import { useMemo } from 'react';

/** A tap this soon after the same thing was done belongs to the tap that did it. */
export const AGAIN_MS = 500;

export interface Once {
  /**
   * Runs `task`, unless one is running or the same was just done. True when it succeeded,
   * false when it failed, null when the tap was ignored. `onError` gets why it failed.
   */
  (
    what: string,
    task: () => Promise<unknown>,
    onError?: (err: unknown) => void,
  ): Promise<boolean | null>;
  justDone(what: string): boolean;
}

/** Makes a double tap count once. A failed task can be tried again at once. */
export function useOnce(): Once {
  return useMemo(() => {
    let running = false;
    let done = { what: '', at: 0 };
    const justDone = (what: string): boolean => {
      const since = Date.now() - done.at;
      // The phone's clock can be set back.
      return done.what === what && since >= 0 && since < AGAIN_MS;
    };
    const once: (...args: Parameters<Once>) => Promise<boolean | null> = async (
      what,
      task,
      onError,
    ) => {
      if (running || justDone(what)) return null;
      running = true;
      try {
        await task();
        done = { what, at: Date.now() };
        return true;
      } catch (err) {
        onError?.(err);
        return false;
      } finally {
        running = false;
      }
    };
    return Object.assign(once, { justDone });
  }, []);
}
