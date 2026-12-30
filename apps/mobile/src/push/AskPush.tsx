import { useEffect, useState } from 'react';
import { useFan } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { ConfirmSheet } from '@/ui';
import { usePush } from './usePush';

/**
 * Says why before the phone asks: its question comes only once. "Not now" keeps that question
 * for the switch in Settings.
 */
export function AskPush({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { push } = useFan();
  const { wanted, permission } = usePush();
  const [working, setWorking] = useState(false);
  const [broken, setBroken] = useState(false);

  // The phone has its answer. The token can take long, and nobody needs to wait for it.
  const answered = working && wanted === true && permission !== null;
  const settled = answered && permission !== 'undetermined';
  useEffect(() => {
    if (settled) onDone();
  }, [settled, onDone]);

  async function carryOut(task: () => Promise<unknown>): Promise<void> {
    setWorking(true);
    setBroken(false);
    try {
      await task();
      onDone();
    } catch {
      setBroken(true);
      setWorking(false);
    }
  }
  const notNow = () => void carryOut(push.disablePush);

  return (
    <ConfirmSheet
      visible
      title={t('mobile.push.ask')}
      text={t('mobile.push.askText')}
      error={broken ? t('mobile.storageFailed') : null}
      busy={working}
      locked={working}
      choices={[
        {
          label: t('mobile.push.yes'),
          busy: working,
          onPress: () => void carryOut(push.enablePush),
        },
      ]}
      cancelLabel={t('mobile.push.notNow')}
      onCancel={notNow}
    />
  );
}
