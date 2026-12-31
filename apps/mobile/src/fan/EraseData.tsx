import { ApiError } from '@ss/sdk';
import { useState } from 'react';
import { useFan } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { Banner, Button, ConfirmSheet } from '@/ui';

/** "Delete my data on this phone": see `Fan.erase`. */
export function EraseData() {
  const { t } = useI18n();
  const fan = useFan();
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);
  /** Why nothing was deleted. */
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<'done' | 'partly' | null>(null);

  async function erase(): Promise<void> {
    setWorking(true);
    setFailure(null);
    try {
      setResult(await fan.erase());
      setAsking(false);
    } catch (err) {
      setFailure(t(err instanceof ApiError ? 'mobile.erase.offline' : 'mobile.storageFailed'));
    } finally {
      setWorking(false);
    }
  }

  return (
    <>
      {result === 'done' && <Banner tone="info" text={t('mobile.erase.done')} />}
      {result === 'partly' && <Banner tone="warning" text={t('mobile.erase.partly')} />}
      <Button
        kind="danger"
        label={t('mobile.erase.button')}
        onPress={() => {
          setResult(null);
          setFailure(null);
          setAsking(true);
        }}
      />
      <ConfirmSheet
        visible={asking}
        title={t('mobile.erase.ask')}
        text={`${t('mobile.erase.goes')}\n\n${t('mobile.erase.stays')}`}
        error={failure}
        busy={working}
        locked={working}
        choices={[
          {
            label: t('mobile.erase.confirm'),
            kind: 'danger',
            busy: working,
            onPress: () => void erase(),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
