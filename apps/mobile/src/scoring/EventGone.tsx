import { useI18n } from '@/i18n';
import { Button, Sheet, Text } from '@/ui';

/**
 * In place of a question about an action that was removed, or refused, since it was asked, or
 * whose team another phone has `taken`.
 */
export function EventGone({ taken, onClose }: { taken: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet title={t(taken ? 'mobile.edit.takenTitle' : 'mobile.edit.goneTitle')} onClose={onClose}>
      <Text>{t(taken ? 'mobile.edit.taken' : 'mobile.edit.gone')}</Text>
      <Button label={t('mobile.close')} onPress={onClose} />
    </Sheet>
  );
}
