import { useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useI18n } from '@/i18n';
import { TARGET, usePalette } from '@/theme';
import { Banner, Icon, Text } from '@/ui';

const LINK = /\bhttps?:\/\/[^\s<>"'()[\]{}]+/gi;

/** The web addresses in a text, each once, without the full stop that ends the sentence. */
export const linksIn = (text: string): string[] => [
  ...new Set((text.match(LINK) ?? []).map((link) => link.replace(/[.,;:!?…]+$/, ''))),
];

/** The body as it is: text. Its links are listed below, where each is large enough to press. */
export function PostBody({ body }: { body: string }) {
  const { t } = useI18n();
  const c = usePalette();
  const [failed, setFailed] = useState(false);
  const links = linksIn(body);
  return (
    <View style={{ gap: 16 }}>
      <Text selectable>{body}</Text>
      {links.length > 0 && (
        <View>
          <Text kind="heading" accessibilityRole="header">
            {t('mobile.news.links')}
          </Text>
          {links.map((link) => (
            <Pressable
              key={link}
              accessibilityRole="link"
              accessibilityLabel={link}
              accessibilityHint={t('mobile.news.linkHint')}
              onPress={() => {
                setFailed(false);
                Linking.openURL(link).catch(() => setFailed(true));
              }}
              style={({ pressed }) => ({
                minHeight: TARGET,
                minWidth: TARGET,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingVertical: 8,
                backgroundColor: pressed ? c.pressed : undefined,
              })}
            >
              <Icon name="open-outline" color={c.link} />
              <Text color={c.link} style={{ flex: 1, textDecorationLine: 'underline' }}>
                {link}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {failed && <Banner tone="error" text={t('mobile.news.linkFailed')} />}
    </View>
  );
}
