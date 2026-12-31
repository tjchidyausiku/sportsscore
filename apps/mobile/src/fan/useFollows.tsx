import type { Follow, FollowKind } from '@ss/sdk';
import { useMemo, useSyncExternalStore } from 'react';
import { useFan } from '@/AppProvider';
import type { FollowsState, FollowStore } from './follows';

export interface Follows extends Pick<FollowStore, 'change' | 'toggle' | 'told'> {
  /** What the phone follows, without what has no public page now. */
  follows: Follow[];
  isFollowing(kind: FollowKind, id: string): boolean;
  hidden: FollowsState['hidden'];
  untold: FollowsState['untold'];
}

/** What this phone follows. `toggle` resolves once the phone has saved it. */
export function useFollows(): Follows {
  const { follows: store } = useFan();
  const state = useSyncExternalStore(store.subscribe, store.state);
  return useMemo(() => {
    const { hidden, untold } = state;
    return {
      follows: state.follows.filter(({ slug }) => !hidden.includes(slug)),
      isFollowing: (kind, id) =>
        state.follows.some((follow) => follow.kind === kind && follow.targetId === id),
      hidden,
      untold,
      change: store.change,
      toggle: store.toggle,
      told: store.told,
    };
  }, [state, store]);
}
