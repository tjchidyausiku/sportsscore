import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useSession } from '@/AppProvider';
import { useI18n, type LanguageChoice } from '@/i18n';
import { usePalette } from '@/theme';
import { Button, Icon, ListRow, Screen, Text } from '@/ui';

const LANGUAGES: { choice: LanguageChoice; label: string }[] = [
  { choice: 'system', label: 'mobile.settings.languageSystem' },
  { choice: 'en', label: 'mobile.lang.en' },
  { choice: 'sn', label: 'mobile.lang.sn' },
  { choice: 'nd', label: 'mobile.lang.nd' },
];

export default function Settings() {
  const { t, locale, choice, setChoice } = useI18n();
  const c = usePalette();
  const router = useRouter();
  const { user, signOut } = useSession();
  const [leaving, setLeaving] = useState(false);

  async function leave(): Promise<void> {
    setLeaving(true);
    try {
      await signOut();
    } finally {
      setLeaving(false);
    }
  }

  return (
    <Screen>
      <Section title={t('mobile.settings.account')}>
        <Text>
          {user
            ? t('mobile.settings.signedInAs', { name: user.displayName })
            : t('mobile.settings.signedOut')}
        </Text>
        {user ? (
          <Button
            kind="secondary"
            label={t('auth.logout')}
            busy={leaving}
            onPress={() => void leave()}
          />
        ) : (
          <Button label={t('auth.login')} onPress={() => router.push('/sign-in')} />
        )}
      </Section>

      <Section title={t('mobile.settings.language')}>
        {locale !== 'en' && <Text muted>{t('mobile.settings.languagePartial')}</Text>}
        <View accessibilityRole="radiogroup">
          {LANGUAGES.map((language) => (
            <ListRow
              key={language.choice}
              title={t(language.label)}
              checked={choice === language.choice}
              onPress={() => setChoice(language.choice)}
              trailing={
                choice === language.choice && <Icon name="checkmark-circle" color={c.link} />
              }
            />
          ))}
        </View>
      </Section>

      <Section title={t('mobile.settings.about')}>
        <Text>
          {t('mobile.settings.version', { version: Constants.expoConfig?.version ?? '' })}
        </Text>
      </Section>
    </Screen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 12, paddingBottom: 12 }}>
      <Text kind="heading" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}
