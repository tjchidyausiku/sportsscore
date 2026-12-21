'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => undefined;

/** False during SSR and before hydration; true once client handlers are attached. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
