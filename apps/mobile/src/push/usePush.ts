import { useSyncExternalStore } from 'react';
import { useFan } from '@/AppProvider';
import type { PushState } from './register';

/** Whether this phone is notified, as it is now. */
export function usePush(): PushState {
  const { push } = useFan();
  return useSyncExternalStore(push.subscribe, push.state);
}
