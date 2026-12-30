import { Pressable, useWindowDimensions, View } from 'react-native';
import { TARGET, usePalette } from '@/theme';
import { Text, useRoom } from '@/ui';

const SIZE = 15;
/** Of a letter of a semibold label, in parts of its size. */
const LETTER = 0.6;

/** The parts of a page as one row of equal tabs; fewer in a row where the text is large. */
export function Sections<K extends string>(props: {
  label: string;
  options: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  const { label, options, value, onChange } = props;
  const c = usePalette();
  const { fontScale } = useWindowDimensions();
  const room = useRoom();
  const longest = Math.max(...options.map((option) => option.label.length));
  const needed = longest * SIZE * LETTER * fontScale + 4;
  const inRow = [options.length, 2, 1].find((n) => room / n >= needed) ?? 1;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', flexWrap: 'wrap' }}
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
              width: `${100 / inRow}%`,
              minHeight: TARGET,
              minWidth: TARGET,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 2,
              // Only the chosen one stands on a line: it is not told by its colour alone.
              borderBottomWidth: 3,
              borderBottomColor: checked ? c.link : 'transparent',
              backgroundColor: pressed ? c.pressed : undefined,
            })}
          >
            <Text
              kind="small"
              color={checked ? c.link : c.muted}
              style={{ fontWeight: '600', textAlign: 'center' }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
