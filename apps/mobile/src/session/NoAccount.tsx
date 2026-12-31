import { useState } from 'react';
import { Linking } from 'react-native';
import { webUrl } from '@/config';
import { useI18n } from '@/i18n';
import { Banner, Button, Text } from '@/ui';

/** Accounts are made on the website. A build without its address only says so. */
export function NoAccount() {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  const web = webUrl();
  const open = () => {
    setFailed(false);
    Linking.openURL(`${web}/register`).catch(() => setFailed(true));
  };
  return (
    <>
      <Text muted>{t('mobile.signIn.noAccountText')}</Text>
      {failed && <Banner tone="error" text={t('mobile.signIn.noBrowser', { url: `${web}` })} />}
      {web && <Button kind="secondary" label={t('mobile.signIn.noAccount')} onPress={open} />}
    </>
  );
}
