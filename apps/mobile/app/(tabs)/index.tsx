import { useI18n } from '@/i18n';
import { Empty, Screen } from '@/ui';

export default function Home() {
  const { t } = useI18n();
  return (
    <Screen>
      <Empty icon="shield-outline" title={t('mobile.home.title')} text={t('mobile.home.text')} />
    </Screen>
  );
}
