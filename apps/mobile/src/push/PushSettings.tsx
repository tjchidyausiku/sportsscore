import { Linking } from 'react-native';
import { useFan } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { usePalette } from '@/theme';
import { Banner, Icon, ListRow, Text } from '@/ui';
import { usePush } from './usePush';

/** The switch, and why nothing arrives although it is on. */
export function PushSettings({ attempt }: { attempt: (task: () => Promise<unknown>) => void }) {
  const { t } = useI18n();
  const c = usePalette();
  const { push } = useFan();
  const { available, wanted, permission, trouble, leaving } = usePush();
  if (!available) return <Text muted>{t('mobile.push.unavailable')}</Text>;
  /** Wanted here, but not allowed by the phone. */
  const missing = wanted === true && permission !== null && permission !== 'granted';
  // Else the switch brings up the phone's question.
  const refused = wanted === true && permission === 'denied';
  const on = wanted === true && !missing;
  const state = t(on ? 'mobile.push.on' : 'mobile.push.off');
  return (
    <>
      <ListRow
        toggle
        checked={on}
        title={t('mobile.push.switch')}
        subtitle={t('mobile.push.help')}
        onPress={() => attempt(() => (on ? push.disablePush() : push.enablePush()))}
        trailing={
          <>
            <Text>{state}</Text>
            <Icon
              name={on ? 'toggle' : 'toggle-outline'}
              color={on ? c.link : c.control}
              size={36}
            />
          </>
        }
      />
      {refused && (
        <Banner
          tone="warning"
          text={t('mobile.push.denied')}
          action={{
            label: t('mobile.push.openSettings'),
            onPress: () => attempt(() => Linking.openSettings()),
          }}
        />
      )}
      {on && trouble && (
        <Banner
          tone="info"
          text={t(trouble === 'waiting' ? 'mobile.push.waiting' : 'mobile.push.unavailable')}
        />
      )}
      {leaving && <Banner tone="info" text={t('mobile.push.leaving')} />}
    </>
  );
}
