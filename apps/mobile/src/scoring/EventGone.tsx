import { useI18n } from '@/i18n';
import { Button, Sheet, Text } from '@/ui';

/** In place of a question about an action that was removed, or refused, since it was asked. */
export function EventGone({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet title={t('mobile.edit.goneTitle')} onClose={onClose}>
      <Text>{t('mobile.edit.gone')}</Text>
      <Button label={t('mobile.close')} onPress={onClose} />
    </Sheet>
  );
}
