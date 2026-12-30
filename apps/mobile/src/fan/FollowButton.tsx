import type { Follow } from '@ss/sdk';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { AskPush } from '@/push/AskPush';
import { Banner, Button } from '@/ui';
import { useFollowing } from './useFollowing';

export function FollowButton({ name, follow }: { name: string; follow: Follow }) {
  const { t } = useI18n();
  const { isOn, press, error, asking, asked } = useFollowing();
  const on = isOn([follow]);
  return (
    <View style={{ gap: 12, alignItems: 'flex-start' }}>
      <Button
        kind={on ? 'secondary' : 'primary'}
        label={t(on ? 'mobile.follow.on' : 'mobile.follow.start')}
        accessibilityLabel={t(on ? 'mobile.follow.stopThis' : 'mobile.follow.startThis', { name })}
        onPress={() => press([follow])}
      />
      {error && <Banner tone="error" text={error} />}
      {asking && <AskPush onDone={asked} />}
    </View>
  );
}
