import { View } from 'react-native';
import { GAP, usePalette } from '@/theme';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export interface EmptyProps {
  title: string;
  text: string;
  icon?: IconName;
  action?: { label: string; onPress: () => void };
}

/** Stands where content would be, and says why there is none. */
export function Empty({ title, text, icon, action }: EmptyProps) {
  const c = usePalette();
  return (
    <View style={{ gap: 12, padding: GAP, maxWidth: 480 }}>
      {icon && <Icon name={icon} size={36} color={c.link} />}
      <Text kind="title" accessibilityRole="header">
        {title}
      </Text>
      <Text muted>{text}</Text>
      {action && <Button label={action.label} onPress={action.onPress} />}
    </View>
  );
}
