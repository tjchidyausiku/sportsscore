import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useSession } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { Banner, Button, Empty, Screen } from '@/ui';

/** Says that the server ended the session, and what is still on the phone. */
export function ExpiredNotice() {
  const { t } = useI18n();
  const { user, expired } = useSession();
  // It may be about somebody else than who is signed in now.
  if (user || !expired) return null;
  const { unsent } = expired;
  const key =
    unsent === 0
      ? 'mobile.signIn.expired'
      : unsent === 1
        ? 'mobile.signIn.expiredUnsent.one'
        : 'mobile.signIn.expiredUnsent.many';
  return <Banner tone="warning" text={t(key, { count: unsent })} />;
}

/** In place of a screen for scorers, while nobody is signed in. */
export function SignInPrompt() {
  const { t } = useI18n();
  const router = useRouter();
  const { unreadable, restore } = useSession();
  const [broken, setBroken] = useState(false);

  const tryAgain = () => {
    setBroken(false);
    restore().catch(() => setBroken(true));
  };
  const logIn = { label: t('auth.login'), onPress: () => router.navigate('/sign-in') };

  if (unreadable) {
    return (
      <Screen>
        {broken && <Banner tone="error" text={t('mobile.storageFailed')} />}
        <Empty
          icon="alert-circle-outline"
          title={t('mobile.signIn.unreadable')}
          text={t('mobile.signIn.unreadableText')}
          action={{ label: t('mobile.tryAgain'), onPress: tryAgain }}
        />
        <Button kind="secondary" {...logIn} />
      </Screen>
    );
  }
  return (
    <Screen>
      <ExpiredNotice />
      <Empty
        icon="stopwatch-outline"
        title={t('mobile.signIn.promptTitle')}
        text={t('mobile.signIn.promptText')}
        action={logIn}
      />
      <Button
        kind="secondary"
        label={t('mobile.join.title')}
        onPress={() => router.navigate('/join')}
      />
    </Screen>
  );
}
