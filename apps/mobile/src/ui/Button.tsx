import { ActivityIndicator, Pressable } from 'react-native';
import { TARGET, usePalette } from '@/theme';
import { Text } from './Text';

export interface ButtonProps {
  label: string;
  onPress: () => void;
  /** `primary` for the one thing the screen is for. */
  kind?: 'primary' | 'secondary' | 'danger';
  /** Working on it: cannot be pressed again. */
  busy?: boolean;
  disabled?: boolean;
  /** For a narrow place: leaves more room for a long word. */
  compact?: boolean;
  /** For a screen reader, when the label alone does not say enough. */
  accessibilityLabel?: string;
}

export function Button(props: ButtonProps) {
  const { label, onPress, kind = 'primary', busy = false, compact, accessibilityLabel } = props;
  const c = usePalette();
  const disabled = busy || (props.disabled ?? false);
  const [ground, ink] = {
    primary: [c.brand, c.onBrand],
    secondary: [c.background, c.text],
    danger: [c.danger, c.onDanger],
  }[kind] as [string, string];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: TARGET,
        minWidth: TARGET,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: compact ? 8 : 20,
        paddingVertical: 12,
        borderRadius: 10,
        borderWidth: 2,
        borderColor: kind === 'secondary' ? c.control : ground,
        backgroundColor: ground,
        opacity: pressed ? 0.75 : disabled ? 0.6 : 1,
      })}
    >
      {busy && <ActivityIndicator color={ink} />}
      <Text kind="strong" color={ink} style={{ textAlign: 'center', flexShrink: 1 }}>
        {label}
      </Text>
    </Pressable>
  );
}
