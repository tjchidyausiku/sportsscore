import { Text as NativeText, type TextProps } from 'react-native';
import { usePalette } from '@/theme';

/** Follows the size of text chosen on the phone, without a limit. */
const styles = {
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: '700' },
  strong: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 24, fontWeight: '400' },
  small: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
} as const;

export function Text({
  kind = 'body',
  muted = false,
  color,
  style,
  ...rest
}: TextProps & { kind?: keyof typeof styles; muted?: boolean; color?: string }) {
  const c = usePalette();
  return (
    <NativeText
      {...rest}
      style={[styles[kind], { color: color ?? (muted ? c.muted : c.text) }, style]}
    />
  );
}
