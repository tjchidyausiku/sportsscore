import { useRouter } from 'expo-router';
import { useSession } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { Banner, Empty, Screen } from '@/ui';

/** Says that the server ended the session, and what is still on the phone. */
export function ExpiredNotice() {
  const { t } = useI18n();
  const { expired } = useSession();
  if (!expired) return null;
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
  return (
    <Screen>
      <ExpiredNotice />
      <Empty
        icon="stopwatch-outline"
        title={t('mobile.signIn.promptTitle')}
        text={t('mobile.signIn.promptText')}
        action={{ label: t('auth.login'), onPress: () => router.push('/sign-in') }}
      />
    </Screen>
  );
}
