import { useState } from 'react';
import { useFan } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { ConfirmSheet } from '@/ui';

/**
 * Says why before the phone asks: its question comes only once. "Not now" keeps that question
 * for the switch in Settings.
 */
export function AskPush({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { push } = useFan();
  const [working, setWorking] = useState(false);
  const [broken, setBroken] = useState(false);

  async function carryOut(task: () => Promise<unknown>): Promise<void> {
    setWorking(true);
    setBroken(false);
    try {
      await task();
    } catch {
      setBroken(true);
      setWorking(false);
    }
  }
  const notNow = () => void carryOut(() => push.disablePush().then(onDone));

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
          onPress: () => void carryOut(() => push.enablePush(onDone)),
        },
      ]}
      cancelLabel={t('mobile.push.notNow')}
      onCancel={notNow}
    />
  );
}
