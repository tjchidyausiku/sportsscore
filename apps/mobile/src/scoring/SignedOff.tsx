import { useState } from 'react';
import { useI18n } from '@/i18n';
import { ConfirmSheet } from '@/ui';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** Asks before a correction clears the sign-offs of the match. */
export function ClearSignOffs(props: {
  view: MatchView;
  words: Words;
  onYes: () => void;
  onCancel: () => void;
}) {
  const { view, words, onYes, onCancel } = props;
  const { t } = useI18n();
  // As they were when the question came up.
  const [who] = useState(() => view.match.signOffs.map(({ role }) => words.role(role)).join(', '));
  return (
    <ConfirmSheet
      visible
      title={t('mobile.signOff.clearTitle')}
      text={t('mobile.signOff.clearText', { who })}
      choices={[{ label: t('mobile.signOff.clearYes'), onPress: onYes }]}
      cancelLabel={t('common.cancel')}
      onCancel={onCancel}
    />
  );
}

/**
 * Asks that at the moment something is saved: the match may have been signed since the scorer
 * began. Show `question` instead of what asked, which keeps its answers.
 */
export function useSignOffGuard(view: MatchView, words: Words) {
  const [save, setSave] = useState<(() => void) | null>(null);
  return {
    /** Calls `next` now, or once the scorer agrees that the sign-offs are cleared. */
    guard(next: () => void): void {
      if (view.match.signOffs.length === 0) return next();
      // The first of two taps counts.
      setSave((now) => now ?? next);
    },
    question: save && (
      <ClearSignOffs
        view={view}
        words={words}
        onYes={() => {
          setSave(null);
          save();
        }}
        onCancel={() => setSave(null)}
      />
    ),
  };
}
