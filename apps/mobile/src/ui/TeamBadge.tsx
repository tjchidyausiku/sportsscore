import { mediaKeyFromUrl } from '@ss/core';
import { Image, View } from 'react-native';
import { apiUrl } from '@/config';
import { usePalette } from '@/theme';
import { Text } from './Text';

/** The first letters of up to two words: "Highlanders FC" gives "HF". */
const initials = (name: string): string =>
  name
    .split(/[\s\-/.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0])
    .join('')
    .toUpperCase();

export interface TeamBadgeProps {
  name: string;
  /** As the API gives it (`/media/<key>`). */
  logoUrl?: string | null;
  size?: number;
}

/** The team's crest, or its letters. The name stands next to it, so it is not read out. */
export function TeamBadge({ name, logoUrl = null, size = 40 }: TeamBadgeProps) {
  const c = usePalette();
  const key = mediaKeyFromUrl(logoUrl);
  const shape = { width: size, height: size, borderRadius: size / 5 };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        shape,
        { alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface },
      ]}
    >
      {key === null ? (
        // The one text of a fixed size: it is a picture.
        <Text
          allowFontScaling={false}
          style={{ fontSize: size * 0.4, fontWeight: '700', lineHeight: size * 0.5 }}
        >
          {initials(name)}
        </Text>
      ) : (
        <Image
          source={{ uri: `${apiUrl()}/v1/public/media/${key}` }}
          resizeMode="contain"
          style={shape}
        />
      )}
    </View>
  );
}
