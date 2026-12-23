import type { ComponentRef, Ref } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';
import { TARGET, usePalette } from '@/theme';
import { Text } from './Text';

/** What a ref to a field gives. */
export type Field = ComponentRef<typeof TextInput>;

export function TextField({
  label,
  ref,
  ...rest
}: TextInputProps & { label: string; ref?: Ref<Field> }) {
  const c = usePalette();
  return (
    <View style={{ gap: 6 }}>
      {/* The field itself carries the label for a screen reader. */}
      <Text kind="strong" accessibilityElementsHidden importantForAccessibility="no" aria-hidden>
        {label}
      </Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        placeholderTextColor={c.muted}
        {...rest}
        style={{
          minHeight: TARGET + 4,
          paddingHorizontal: 14,
          paddingVertical: 12,
          borderWidth: 2,
          borderColor: c.control,
          borderRadius: 10,
          fontSize: 17,
          color: c.text,
          backgroundColor: c.background,
        }}
      />
    </View>
  );
}
