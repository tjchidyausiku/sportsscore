import { mediaKeyFromUrl } from '@ss/core';
import { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import { apiUrl } from '@/config';
import { usePalette, type Palette } from '@/theme';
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
  /** In place of the colours of the phone. */
  palette?: Palette;
  /** The crest is there, or it will not come. It may be called more than once. */
  onSettled?: () => void;
}

/**
 * The team's crest, or its letters: also until the crest is there, or when it cannot be
 * fetched. The name stands next to it, so it is not read out.
 */
export function TeamBadge(props: TeamBadgeProps) {
  const { name, logoUrl = null, size = 40, onSettled } = props;
  const phone = usePalette();
  const c = props.palette ?? phone;
  const key = mediaKeyFromUrl(logoUrl);
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) onSettled?.();
  }, [key, onSettled]);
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
      {(key === null || loaded !== key) && (
        // The one text of a fixed size: it is a picture.
        <Text
          allowFontScaling={false}
          color={c.text}
          style={{ fontSize: size * 0.4, fontWeight: '700', lineHeight: size * 0.5 }}
        >
          {initials(name)}
        </Text>
      )}
      {key !== null && (
        <Image
          source={{ uri: `${apiUrl()}/v1/public/media/${key}` }}
          resizeMode="contain"
          onLoad={() => {
            setLoaded(key);
            onSettled?.();
          }}
          onError={onSettled}
          style={[shape, { position: 'absolute' }]}
        />
      )}
    </View>
  );
}
