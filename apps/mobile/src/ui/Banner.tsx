import { View } from 'react-native';
import { usePalette } from '@/theme';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export interface BannerProps {
  /** An `error` is read out at once by a screen reader. */
  tone: 'info' | 'warning' | 'error';
  text: string;
  action?: BannerAction;
  /** More than one thing that can be done about it. */
  actions?: readonly BannerAction[];
}

export interface BannerAction {
  label: string;
  onPress: () => void;
}

/** The colours and the sign of a tone: ground, ink, icon. */
export function useTone(tone: BannerProps['tone']): [string, string, IconName] {
  const c = usePalette();
  return {
    info: [c.surface, c.text, 'information-circle-outline'],
    warning: [c.warning, c.onWarning, 'warning-outline'],
    error: [c.error, c.onError, 'alert-circle-outline'],
  }[tone] as [string, string, IconName];
}

export function Banner({ tone, text, action, actions = action ? [action] : [] }: BannerProps) {
  const [ground, ink, icon] = useTone(tone);
  return (
    <View style={{ gap: 12, padding: 12, borderRadius: 10, backgroundColor: ground }}>
      <View
        accessible
        accessibilityRole={tone === 'error' ? 'alert' : undefined}
        accessibilityLiveRegion={tone === 'error' ? 'assertive' : 'polite'}
        style={{ flexDirection: 'row', gap: 10 }}
      >
        <Icon name={icon} color={ink} />
        <Text color={ink} style={{ flex: 1 }}>
          {text}
        </Text>
      </View>
      {actions.map(({ label, onPress }) => (
        <Button key={label} kind="secondary" label={label} onPress={onPress} />
      ))}
    </View>
  );
}
