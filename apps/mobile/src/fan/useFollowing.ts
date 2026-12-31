import type { Follow } from '@ss/sdk';
import { useState } from 'react';
import { useFan } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { useOnce } from '@/scoring/useOnce';
import { MAX_FOLLOWS, TooManyFollows } from './follows';
import { useFollows } from './useFollows';

/** Follows things together, or none of them any more. One double tap counts once. */
export function useFollowing() {
  const { t } = useI18n();
  const { isFollowing, toggle, change } = useFollows();
  const once = useOnce();
  const { push } = useFan();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const isOn = (all: readonly Follow[]): boolean =>
    all.length > 0 && all.every(({ kind, targetId }) => isFollowing(kind, targetId));

  return {
    isOn,
    /** In words, or null. */
    error,
    /**
     * Something is followed, and nobody has asked yet whether the phone may be notified of it:
     * show `AskPush`, and call `asked` when it is done.
     */
    asking,
    asked: () => setAsking(false),
    press(all: readonly Follow[]): void {
      const on = isOn(all);
      const [first] = all;
      if (!first) return;
      const task = () => (all.length === 1 ? toggle(first) : on ? change([], all) : change(all));
      setError(null);
      const what = all.map(({ kind, targetId }) => `${kind} ${targetId}`).join();
      void once(what, task, (err) =>
        setError(
          err instanceof TooManyFollows
            ? t('mobile.follow.full', { count: MAX_FOLLOWS })
            : t('mobile.storageFailed'),
        ),
      ).then((done) => {
        const { available, wanted } = push.state();
        if (done && !on && available && wanted === null) setAsking(true);
      });
    },
  };
}
