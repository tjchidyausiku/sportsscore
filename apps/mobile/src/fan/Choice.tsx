import { Pressable, View } from 'react-native';
import { TARGET, usePalette } from '@/theme';
import { Text } from '@/ui';

/** One of a few, side by side; they wrap where they do not fit. */
export function Choice<K extends string>(props: {
  /** What is chosen, for a screen reader. */
  label: string;
  options: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  const { label, options, value, onChange } = props;
  const c = usePalette();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
    >
      {options.map((option) => {
        const checked = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked }}
            onPress={() => onChange(option.key)}
            style={({ pressed }) => ({
              minHeight: TARGET,
              minWidth: TARGET,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 10,
              paddingVertical: 10,
              borderRadius: 10,
              borderWidth: 2,
              borderColor: checked ? c.brand : c.control,
              backgroundColor: checked ? c.brand : pressed ? c.pressed : c.background,
            })}
          >
            <Text
              kind="small"
              color={checked ? c.onBrand : c.text}
              // Not by its colour alone.
              style={{ fontWeight: '600', textDecorationLine: checked ? 'underline' : 'none' }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
