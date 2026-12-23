import type { ScoringStore, SyncOutcome } from '@ss/scoring';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import type { ScoringSync } from '@/scoring/sync';
import { ConfirmSheet } from '@/ui';
import type { Session } from './session';

/** Why "Send now" left something behind. */
function failureKey(blocked: SyncOutcome | null): string {
  if (blocked === 'offline') return 'mobile.signOut.failed.offline';
  if (blocked === 'forbidden') return 'mobile.signOut.failed.forbidden';
  if (blocked !== null && typeof blocked === 'object') return 'mobile.signOut.failed.takenOver';
  return 'errors.unknown';
}

/** What to do with unsent actions before the user signs out. */
export function SignOutSheet(props: {
  unsent: number;
  session: Session;
  store: ScoringStore;
  scoring: ScoringSync;
  /** Signed out or not: the question is settled. */
  onClose: () => void;
}) {
  const { session, store, scoring, onClose } = props;
  const { t } = useI18n();
  const [unsent, setUnsent] = useState(props.unsent);
  const [working, setWorking] = useState<'send' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function carryOut(choice: 'send' | 'delete', task: () => Promise<string | null>) {
    setWorking(choice);
    setError(null);
    let failure: string | null;
    try {
      failure = await task();
    } catch {
      failure = 'errors.unknown';
    }
    if (failure === null) return onClose();
    setWorking(null);
    setError(failure);
  }

  const send = async () => {
    const { left, blocked } = await scoring.syncAll();
    // The server ended the session itself: what is left stays for the next sign-in.
    if (!session.state().user) return null;
    if (left > 0) {
      setUnsent(left);
      return failureKey(blocked);
    }
    await session.end();
    return null;
  };
  const discard = async () => {
    const { user } = session.state();
    if (user) await store.discardUnsent(user.id);
    await session.end();
    return null;
  };

  return (
    <ConfirmSheet
      visible
      title={t('mobile.signOut.title')}
      text={t(unsent === 1 ? 'mobile.signOut.text.one' : 'mobile.signOut.text.many', {
        count: unsent,
      })}
      error={error && t(error)}
      busy={working !== null}
      choices={[
        {
          label: t('mobile.signOut.send'),
          busy: working === 'send',
          onPress: () => void carryOut('send', send),
        },
        {
          label: t('mobile.signOut.delete'),
          kind: 'danger',
          busy: working === 'delete',
          onPress: () => void carryOut('delete', discard),
        },
      ]}
      cancelLabel={t('common.cancel')}
      onCancel={onClose}
    />
  );
}
