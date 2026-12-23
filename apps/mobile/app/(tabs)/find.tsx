import { useI18n } from '@/i18n';
import { Empty, Screen } from '@/ui';

export default function Find() {
  const { t } = useI18n();
  return (
    <Screen>
      <Empty icon="search-outline" title={t('mobile.find.title')} text={t('mobile.find.text')} />
    </Screen>
  );
}
