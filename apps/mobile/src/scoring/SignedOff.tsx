import { useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n';
import { ConfirmSheet } from '@/ui';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** Asks before a correction clears the sign-offs of the match. */
export function ClearSignOffs(props: {
  view: MatchView;
  words: Words;
  /** Why the correction could not be saved. */
  error?: string | null;
  onYes: () => void;
  onCancel: () => void;
}) {
  const { view, words, error, onYes, onCancel } = props;
  const { t } = useI18n();
  const who = view.match.signOffs.map(({ role }) => words.role(role)).join(', ');
  return (
    <ConfirmSheet
      visible
      title={t('mobile.signOff.clearTitle')}
      text={t('mobile.signOff.clearText', { who })}
      error={error}
      choices={[{ label: t('mobile.signOff.clearYes'), onPress: onYes }]}
      cancelLabel={t('common.cancel')}
      onCancel={onCancel}
    />
  );
}

/** Asks that first, when there are any, and then shows the correction. */
export function SignedOff(props: {
  view: MatchView;
  words: Words;
  onCancel: () => void;
  children: ReactNode;
}) {
  const { view, words, onCancel, children } = props;
  const [accepted, setAccepted] = useState(view.match.signOffs.length === 0);
  if (accepted) return children;
  return (
    <ClearSignOffs view={view} words={words} onYes={() => setAccepted(true)} onCancel={onCancel} />
  );
}
