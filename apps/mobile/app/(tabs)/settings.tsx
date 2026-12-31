import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { useSession } from '@/AppProvider';
import { EraseData } from '@/fan/EraseData';
import { useI18n, type LanguageChoice } from '@/i18n';
import { PushSettings } from '@/push/PushSettings';
import { usePalette } from '@/theme';
import { Banner, Button, Icon, ListRow, Screen, Text } from '@/ui';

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
  /** The phone could not save or read something. */
  const [broken, setBroken] = useState(false);

  /** For what fails only when the phone's database does. */
  async function attempt(task: () => Promise<unknown>): Promise<void> {
    setBroken(false);
    try {
      await task();
    } catch {
      setBroken(true);
    }
  }

  async function leave(): Promise<void> {
    setLeaving(true);
    await attempt(signOut);
    setLeaving(false);
  }

  return (
    <Screen>
      {broken && <Banner tone="error" text={t('mobile.storageFailed')} />}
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
          <Button label={t('auth.login')} onPress={() => router.navigate('/sign-in')} />
        )}
      </Section>

      <Section title={t('mobile.push.title')}>
        <PushSettings attempt={(task) => void attempt(task)} />
      </Section>

      <Section title={t('mobile.settings.language')}>
        {locale !== 'en' && <Text muted>{t('mobile.settings.languagePartial')}</Text>}
        <View accessibilityRole="radiogroup">
          {LANGUAGES.map((language) => (
            <ListRow
              key={language.choice}
              title={t(language.label)}
              checked={choice === language.choice}
              onPress={() => void attempt(() => setChoice(language.choice))}
              trailing={
                choice === language.choice && <Icon name="checkmark-circle" color={c.link} />
              }
            />
          ))}
        </View>
      </Section>

      <Section title={t('mobile.erase.title')}>
        <EraseData />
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
