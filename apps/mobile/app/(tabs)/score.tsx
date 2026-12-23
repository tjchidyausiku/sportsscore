import { ActivityIndicator, RefreshControl, SectionList, View } from 'react-native';
import { useSession } from '@/AppProvider';
import { useI18n, writeDate, writeMoment } from '@/i18n';
import { MatchRow } from '@/scoring/MatchRow';
import { scoringOrgs, type MatchDay } from '@/scoring/matches';
import { useMatches, type MatchList } from '@/scoring/useMatches';
import { SignInPrompt } from '@/session/SignInPrompt';
import { GAP, usePalette } from '@/theme';
import { Banner, Empty, Screen, Text } from '@/ui';
import { useOnline } from '@/useOnline';

export default function Score() {
  const { user } = useSession();
  return user ? <Matches /> : <SignInPrompt />;
}

function Matches() {
  const { t, locale } = useI18n();
  const c = usePalette();
  const { orgs } = useSession();
  const list = useMatches();
  const { days, unsent, updating, refresh } = list;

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
            refreshing={updating && list.updatedAt !== null}
            onRefresh={refresh}
            tintColor={c.link}
            colors={[c.link]}
          />
        }
        ListHeaderComponent={<Freshness list={list} />}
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
            showOrg={orgs.length > 1}
          />
        )}
      />
    </Screen>
  );
}

/** How old the list is, and whether it could be updated. */
function Freshness({ list: { updatedAt, failed } }: { list: MatchList }) {
  const { t, locale } = useI18n();
  const online = useOnline();
  if (updatedAt === null) return null;
  return (
    <View style={{ gap: 10, paddingHorizontal: GAP, paddingVertical: 12 }}>
      {failed && (
        <Banner
          tone="warning"
          text={t(online ? 'mobile.matches.updateFailed' : 'mobile.matches.offline')}
        />
      )}
      <Text kind="small" muted>
        {t('mobile.matches.updated', { time: writeMoment(locale, updatedAt) })}
      </Text>
    </View>
  );
}

/** Why there is nothing to choose from. */
function NoMatches({ list: { updatedAt, updating, refresh } }: { list: MatchList }) {
  const { t } = useI18n();
  const c = usePalette();
  const { orgs } = useSession();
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
  if (updatedAt !== null) {
    return <Empty title={t('mobile.matches.none')} text={t('mobile.matches.noneText')} />;
  }
  if (updating) {
    return (
      <ActivityIndicator
        size="large"
        color={c.link}
        accessibilityLabel={t('mobile.working')}
        style={{ padding: 48 }}
      />
    );
  }
  return (
    <Empty
      icon="cloud-offline-outline"
      title={t('mobile.matches.neverLoaded')}
      text={t('mobile.matches.neverLoadedText')}
      action={{ label: t('mobile.tryAgain'), onPress: refresh }}
    />
  );
}
