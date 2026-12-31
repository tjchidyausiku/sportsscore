import { View } from 'react-native';
import { usePalette } from '@/theme';
import { Icon, Text } from '@/ui';

/** What a team says is wrong or missing: with a sign and in full ink, so that it stands out. */
export function FlagLine({ text }: { text: string }) {
  const c = usePalette();
  return (
    <View testID="flag-line" style={{ flexDirection: 'row', gap: 6 }}>
      <View testID="flag-icon">
        <Icon name="flag" size={18} color={c.text} />
      </View>
      <Text kind="small" style={{ flex: 1, fontWeight: '600' }}>
        {text}
      </Text>
    </View>
  );
}
