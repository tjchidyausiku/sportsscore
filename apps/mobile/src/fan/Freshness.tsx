import { ActivityIndicator, View } from 'react-native';
import { useI18n, writeMoment } from '@/i18n';
import { GAP, usePalette } from '@/theme';
import { Banner, Empty } from '@/ui';
import { useOnline } from '@/useOnline';

/** Says how old the page is, once it could not be updated. */
export function Freshness({ since }: { since: Date | null }) {
  const { t, locale } = useI18n();
  const online = useOnline();
  if (!since) return null;
  const time = writeMoment(locale, since.getTime());
  return (
    <Banner
      tone={online ? 'warning' : 'info'}
      text={t(online ? 'mobile.fan.stale' : 'mobile.fan.offline', { time })}
    />
  );
}

/** Nothing of this page is on the phone, and it cannot be loaded now. */
export function Unloaded({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  const online = useOnline();
  return (
    <Empty
      icon="cloud-offline-outline"
      title={t('mobile.fan.neverLoaded')}
      text={t(online ? 'mobile.fan.neverLoadedText' : 'mobile.fan.neverLoadedOffline')}
      action={{ label: t('mobile.tryAgain'), onPress: onRetry }}
    />
  );
}

export function Waiting() {
  const { t } = useI18n();
  const c = usePalette();
  return (
    <View style={{ padding: GAP * 2 }}>
      <ActivityIndicator size="large" color={c.link} accessibilityLabel={t('mobile.working')} />
    </View>
  );
}
