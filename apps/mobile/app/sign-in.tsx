import { ApiError } from '@ss/sdk';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { useSession } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { NoAccount } from '@/session/NoAccount';
import { ExpiredNotice } from '@/session/SignInPrompt';
import { Banner, Button, Screen, Text, TextField, type Field } from '@/ui';

export default function SignIn() {
  const { t } = useI18n();
  const router = useRouter();
  const { signIn } = useSession();
  const password = useRef<Field>(null);
  const [email, setEmail] = useState('');
  const [secret, setSecret] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    if (busy) return;
    if (!email.trim() || !secret) return setError('mobile.signIn.missing');
    setBusy(true);
    setError(null);
    try {
      await signIn(email.trim(), secret);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'mobile.storageFailed');
      setBusy(false);
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/score');
  }

  return (
    <Screen>
      <ExpiredNotice />
      <Text muted>{t('mobile.signIn.intro')}</Text>
      {error && <Banner tone="error" text={t(error)} />}
      <TextField
        label={t('auth.email')}
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoComplete="email"
        autoCorrect={false}
        inputMode="email"
        textContentType="username"
        maxLength={254}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => password.current?.focus()}
      />
      <TextField
        ref={password}
        label={t('auth.password')}
        value={secret}
        onChangeText={setSecret}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoComplete="current-password"
        autoCorrect={false}
        textContentType="password"
        maxLength={200}
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
      />
      <Button
        kind="secondary"
        label={t(visible ? 'mobile.signIn.hidePassword' : 'mobile.signIn.showPassword')}
        onPress={() => setVisible(!visible)}
      />
      <Button label={t('auth.login')} busy={busy} onPress={() => void submit()} />
      <NoAccount />
    </Screen>
  );
}
