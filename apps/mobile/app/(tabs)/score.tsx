import { useRouter } from 'expo-router';
import { ActivityIndicator, RefreshControl, SectionList, View } from 'react-native';
import { useSession } from '@/AppProvider';
import { useI18n, writeDate, writeMoment } from '@/i18n';
import { MatchRow } from '@/scoring/MatchRow';
import { scoringOrgs, type MatchDay } from '@/scoring/matches';
import { useMatches, type MatchList } from '@/scoring/useMatches';
import { SignInPrompt } from '@/session/SignInPrompt';
import { GAP, usePalette } from '@/theme';
import { Banner, Button, Empty, Screen, Text } from '@/ui';
import { useOnline } from '@/useOnline';

export default function Score() {
  const { user } = useSession();
  return user ? <Matches key={user.id} /> : <SignInPrompt />;
}

function Matches() {
  const { t, locale } = useI18n();
  const c = usePalette();
  const { orgs } = useSession();
  const list = useMatches();
  const { days, unsent, finished, problems, updating, refresh } = list;

  const heading = ({ when, date }: MatchDay) =>
    when === 'date' ? writeDate(locale, date) : t(`mobile.matches.${when}`);

  return (
    <Screen scroll={false}>
      <SectionList
        sections={days}
        keyExtractor={({ fixture }) => fixture.id}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: GAP }}
        refreshControl={
          <RefreshControl
            refreshing={updating && (list.updatedAt !== null || days.length > 0)}
            onRefresh={refresh}
            tintColor={c.link}
            colors={[c.link]}
          />
        }
        ListHeaderComponent={
          <>
            <Freshness list={list} />
            <JoinButton />
          </>
        }
        ListEmptyComponent={<NoMatches list={list} />}
        renderSectionHeader={({ section }) => (
          <View style={{ paddingHorizontal: GAP, paddingVertical: 8, backgroundColor: c.surface }}>
            <Text kind="heading" accessibilityRole="header">
              {heading(section)}
            </Text>
          </View>
        )}
        renderItem={({ item }) => (
          <MatchRow
            match={item}
            unsent={unsent.get(item.fixture.id) ?? 0}
            finished={finished.has(item.fixture.id)}
            problems={problems.get(item.fixture.id) ?? 0}
            showOrg={orgs.length > 1 || !!item.joined}
          />
        )}
      />
    </Screen>
  );
}

/** Also for somebody whom no organisation has let in. */
function JoinButton() {
  const { t } = useI18n();
  const router = useRouter();
  return (
    <View style={{ paddingHorizontal: GAP, paddingVertical: 12 }}>
      <Button
        kind="secondary"
        label={t('mobile.join.title')}
        onPress={() => router.navigate('/join')}
      />
    </View>
  );
}

/** How old the list is, and whether it could be updated. */
function Freshness({ list }: { list: MatchList }) {
  const { updatedAt, days, broken } = list;
  const { t, locale } = useI18n();
  const online = useOnline();
  // An empty page says itself that nothing was received.
  const failed = list.failed && (updatedAt !== null || days.length > 0);
  if (updatedAt === null && !failed && !broken) return null;
  return (
    <View style={{ gap: 10, paddingHorizontal: GAP, paddingVertical: 12 }}>
      {broken && <Banner tone="error" text={t('mobile.storageFailed')} />}
      {failed && (
        <Banner
          tone="warning"
          text={t(
            online || updatedAt === null ? 'mobile.matches.updateFailed' : 'mobile.matches.offline',
          )}
        />
      )}
      {updatedAt !== null && (
        <Text kind="small" muted>
          {t('mobile.matches.updated', { time: writeMoment(locale, updatedAt) })}
        </Text>
      )}
    </View>
  );
}

/** Why there is nothing to choose from. */
function NoMatches({ list: { updatedAt, updating, refresh } }: { list: MatchList }) {
  const { t } = useI18n();
  const c = usePalette();
  const { orgs } = useSession();
  // They may have joined a match, whatever their roles are: that has to be known first.
  if (updatedAt === null && updating) {
    return (
      <ActivityIndicator
        size="large"
        color={c.link}
        accessibilityLabel={t('mobile.working')}
        style={{ padding: 48 }}
      />
    );
  }
  if (updatedAt === null) {
    return (
      <Empty
        icon="cloud-offline-outline"
        title={t('mobile.matches.neverLoaded')}
        text={t('mobile.matches.neverLoadedText')}
        action={{ label: t('mobile.tryAgain'), onPress: refresh }}
      />
    );
  }
  const [only] = orgs;
  if (!only) return <Empty title={t('orgs.empty')} text={t('mobile.matches.noOrgText')} />;
  if (scoringOrgs(orgs).length === 0) {
    return (
      <Empty
        title={t('mobile.matches.noRole')}
        text={
          orgs.length === 1
            ? t('mobile.matches.noRoleText', { org: only.name })
            : t('mobile.matches.noRoleTextMany')
        }
      />
    );
  }
  return <Empty title={t('mobile.matches.none')} text={t('mobile.matches.noneText')} />;
}
