import { useRouter } from 'expo-router';
import { useI18n } from '@/i18n';
import { Empty } from '@/ui';

export type MissingWhat = 'link' | 'org' | 'match' | 'team' | 'post';

/** A link that leads nowhere, or to something that is gone. */
export function Missing({ what }: { what: MissingWhat }) {
  const { t } = useI18n();
  const router = useRouter();
  const text =
    what === 'link'
      ? t('mobile.missing.linkText')
      : what === 'org'
        ? t('mobile.missing.orgText')
        : t('mobile.missing.gone');
  return (
    <Empty
      icon="unlink-outline"
      title={t(`mobile.missing.${what}`)}
      text={text}
      action={{ label: t('mobile.fan.home'), onPress: () => router.dismissTo('/') }}
    />
  );
}
