import { useRouter } from 'expo-router';
import { SectionList, View } from 'react-native';
import { Freshness, Unloaded, Waiting } from '@/fan/Freshness';
import { GoneNotice } from '@/fan/GoneNotice';
import { MatchCard } from '@/fan/MatchCard';
import { useHome } from '@/fan/useHome';
import { usePull } from '@/fan/usePull';
import { useNow } from '@/fan/useNow';
import { useI18n } from '@/i18n';
import { GAP, usePalette } from '@/theme';
import { Banner, Empty, Screen, Text } from '@/ui';

const TITLES = {
  live: 'mobile.home.live',
  today: 'mobile.home.today',
  next: 'mobile.home.next',
  results: 'mobile.home.results',
} as const;

/** What is on now, today, next, and how it ended, of all that is followed. */
export default function Home() {
  const { t } = useI18n();
  const c = usePalette();
  const router = useRouter();
  const now = useNow();
  const home = useHome();
  const { sections, follows, ready, updating, staleSince, failed, failing, refresh } = home;
  const pull = usePull(updating, refresh);

  if (!follows) {
    return (
      <Screen refreshControl={pull}>
        <GoneNotice />
        <Empty
          icon="shield-outline"
          title={t('mobile.home.title')}
          text={t('mobile.home.text')}
          action={{ label: t('mobile.home.find'), onPress: () => router.navigate('/find') }}
        />
      </Screen>
    );
  }
  const nothing = !ready ? (
    <Waiting />
  ) : failed ? (
    <Unloaded onRetry={refresh} />
  ) : updating ? (
    <Waiting />
  ) : (
    <Empty title={t('mobile.home.none')} text={t('mobile.home.noneText')} />
  );
  return (
    <Screen scroll={false}>
      <SectionList
        sections={sections.map(({ key, matches }) => ({ key, data: matches }))}
        keyExtractor={({ fixture }) => fixture.id}
        renderItem={({ item }) => (
          <MatchCard
            slug={item.site.slug}
            timezone={item.site.timezone}
            org={item.site.name}
            match={item}
            now={now}
          />
        )}
        renderSectionHeader={({ section }) => (
          <Text
            kind="heading"
            accessibilityRole="header"
            style={{ paddingHorizontal: GAP, paddingTop: 20, paddingBottom: 8 }}
          >
            {t(TITLES[section.key])}
          </Text>
        )}
        stickySectionHeadersEnabled={false}
        initialNumToRender={20}
        ListHeaderComponent={
          <View style={{ gap: 12, paddingHorizontal: GAP, paddingTop: GAP }}>
            <GoneNotice />
            {sections.length > 0 && failing.all && <Freshness since={staleSince} />}
            {sections.length > 0 && failed && !failing.all && (
              <Banner
                tone="warning"
                text={t('mobile.home.failed', { names: failing.names.join(', ') })}
              />
            )}
          </View>
        }
        ListEmptyComponent={nothing}
        refreshControl={pull}
        style={{ flex: 1, backgroundColor: c.background }}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: GAP }}
      />
    </Screen>
  );
}
