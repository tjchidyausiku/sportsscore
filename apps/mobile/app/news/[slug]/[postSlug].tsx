import type { PublicNewsPost } from '@ss/sdk';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useFan } from '@/AppProvider';
import { Freshness } from '@/fan/Freshness';
import { isPostSlug, isSlug } from '@/fan/ids';
import { keys } from '@/fan/keys';
import { Missing } from '@/fan/Missing';
import { PostBody } from '@/fan/PostBody';
import { standIn, staleSince, useSite } from '@/fan/SitePage';
import { useCached } from '@/fan/useCached';
import { useNow } from '@/fan/useNow';
import { usePull } from '@/fan/usePull';
import { useWhen } from '@/fan/when';
import { useI18n, writeFullDate } from '@/i18n';
import { Screen, Text } from '@/ui';

export default function PostPage() {
  const params = useLocalSearchParams();
  const valid = isSlug(params.slug) && isPostSlug(params.postSlug);
  const slug = valid ? (params.slug as string) : null;
  const postSlug = valid ? (params.postSlug as string) : '';
  const { locale } = useI18n();
  const { site: api } = useFan();
  const now = useNow();
  const when = useWhen();
  const site = useSite(slug);
  const post = useCached<PublicNewsPost>(slug && keys.post(slug, postSlug), () =>
    api(slug ?? '').newsPost(postSlug),
  );
  const pull = usePull(post.loading, () => {
    site.refresh();
    post.refresh();
  });

  if (slug === null) {
    return (
      <Screen>
        <Missing what="link" />
      </Screen>
    );
  }
  const instead = standIn([site, post], 'post');
  if (instead || !site.data || !post.data) return instead;
  const { title, body, publishedAt } = post.data;
  const { date } = when(publishedAt, site.data.timezone, now);
  return (
    <Screen refreshControl={pull}>
      <View style={{ gap: 4 }}>
        <Text kind="title" accessibilityRole="header">
          {title}
        </Text>
        <Text muted>{[site.data.name, writeFullDate(locale, date)].join(' · ')}</Text>
      </View>
      <Freshness since={staleSince([site, post])} />
      <PostBody body={body} />
    </Screen>
  );
}
