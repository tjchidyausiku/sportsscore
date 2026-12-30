import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { usePalette } from '@/theme';
import { Button, Text } from '@/ui';
import type { FollowsState } from './follows';
import { useFollows } from './useFollows';

/** Says once which organisations have taken their page offline. */
export function GoneNotice() {
  const { t } = useI18n();
  const c = usePalette();
  const focused = useIsFocused();
  const { untold, told } = useFollows();
  const [shown, setShown] = useState<FollowsState['untold']>([]);
  useEffect(() => {
    if (!focused || untold.length === 0) return;
    setShown((before) => [
      ...before,
      ...untold.filter(({ slug }) => !before.some((site) => site.slug === slug)),
    ]);
    // It stays until it is read, but does not come back.
    told();
  }, [focused, untold, told]);
  return shown.map(({ slug, name }) => (
    <View
      key={slug}
      accessibilityLiveRegion="polite"
      style={{ gap: 12, padding: 12, borderRadius: 10, backgroundColor: c.surface }}
    >
      <Text kind="strong">{t('mobile.home.goneTitle', { name: name ?? slug })}</Text>
      <Text>{t('mobile.home.goneText')}</Text>
      <Button
        kind="secondary"
        label={t('mobile.home.goneOk')}
        onPress={() => setShown((all) => all.filter((site) => site.slug !== slug))}
      />
    </View>
  ));
}
