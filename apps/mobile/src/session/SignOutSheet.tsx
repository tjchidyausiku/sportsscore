import type { ScoringStore, SyncOutcome } from '@ss/scoring';
import { useRef, useState } from 'react';
import { useI18n } from '@/i18n';
import type { ScoringSync } from '@/scoring/sync';
import { ConfirmSheet } from '@/ui';
import type { Session } from './session';

/** Why "Send now" left something behind. */
function failureKey(blocked: SyncOutcome | null): string {
  if (blocked === 'offline') return 'mobile.signOut.failed.offline';
  if (blocked === 'forbidden') return 'mobile.signOut.failed.forbidden';
  if (blocked === 'held') return 'mobile.signOut.failed.held';
  if (blocked === 'notAllowed') return 'mobile.signOut.failed.notAllowed';
  if (blocked !== null && typeof blocked === 'object') {
    return blocked.taken.length > 0
      ? 'mobile.signOut.failed.taken'
      : 'mobile.signOut.failed.forbidden';
  }
  return 'errors.unknown';
}

/** What to do with unsent actions before the user signs out. */
export function SignOutSheet(props: {
  unsent: number;
  session: Session;
  store: ScoringStore;
  scoring: ScoringSync;
  /** Signed out or not: the question is settled. With what could not be deleted, if anything. */
  onClose: (failure?: unknown) => void;
}) {
  const { session, store, scoring, onClose } = props;
  const { t } = useI18n();
  const [unsent, setUnsent] = useState(props.unsent);
  const [working, setWorking] = useState<'send' | 'delete' | 'leave' | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Ends the sending. */
  const cancel = useRef(new AbortController());

  async function carryOut(choice: 'send' | 'delete', task: () => Promise<string | null>) {
    const { signal } = (cancel.current = new AbortController());
    setWorking(choice);
    setError(null);
    let failure: string | null;
    try {
      failure = await task();
    } catch (err) {
      if (!signal.aborted && !session.state().user) return onClose(err);
      failure = 'mobile.storageFailed';
    }
    // Cancelled: the sheet is gone.
    if (signal.aborted) return;
    if (failure === null) return onClose();
    setWorking(null);
    setError(failure);
  }

  const send = async () => {
    const { signal } = cancel.current;
    const { left, blocked } = await scoring.syncAll(signal);
    // The server ended the session itself: what is left stays for the next sign-in.
    if (signal.aborted || !session.state().user) return null;
    if (left > 0) {
      setUnsent(left);
      return failureKey(blocked);
    }
    // Nothing left to cancel.
    setWorking('leave');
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
      locked={working === 'delete' || working === 'leave'}
      choices={[
        {
          label: t('mobile.signOut.send'),
          busy: working === 'send' || working === 'leave',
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
      onCancel={() => {
        cancel.current.abort();
        onClose();
      }}
    />
  );
}
