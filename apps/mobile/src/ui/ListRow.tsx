import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { GAP, TARGET, usePalette } from '@/theme';
import { Text } from './Text';

export interface ListRowProps {
  title: string;
  subtitle?: string;
  /** Below that, what must not be missed. In a row that can be pressed, the label says it too. */
  note?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** Without it the row is only text. */
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Makes the row one choice of several. */
  checked?: boolean;
  /** Makes the row a switch, which `checked` says is on. Say it in words too. */
  toggle?: boolean;
}

export function ListRow(props: ListRowProps) {
  const { title, subtitle, note, leading, trailing, onPress, checked, toggle } = props;
  const c = usePalette();
  const content = (
    <>
      {leading}
      <View style={{ flex: 1, gap: 2 }}>
        <Text kind="strong">{title}</Text>
        {subtitle !== undefined && (
          <Text kind="small" muted>
            {subtitle}
          </Text>
        )}
        {note}
      </View>
      {trailing}
    </>
  );
  const style = {
    minHeight: TARGET + 8,
    minWidth: TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: GAP,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  } as const;
  if (!onPress) return <View style={style}>{content}</View>;
  return (
    <Pressable
      accessibilityRole={toggle ? 'switch' : checked === undefined ? 'button' : 'radio'}
      accessibilityState={checked === undefined ? undefined : { checked }}
      accessibilityLabel={
        props.accessibilityLabel ?? [title, subtitle].filter((s) => s !== undefined).join(', ')
      }
      accessibilityHint={props.accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => [style, pressed && { backgroundColor: c.pressed }]}
    >
      {content}
    </Pressable>
  );
}
