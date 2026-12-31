import type {
  PublicCompetition,
  PublicLeaders,
  PublicNewsListItem,
  PublicStandings,
  StandingsTables,
} from '@ss/sdk';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useFan } from '@/AppProvider';
import { Choice } from '@/fan/Choice';
import { DivisionPicker, divisionsOf } from '@/fan/DivisionPicker';
import { FollowOrg } from '@/fan/FollowOrg';
import { Freshness, Unloaded, Waiting } from '@/fan/Freshness';
import { isSlug } from '@/fan/ids';
import { keys, type ListView } from '@/fan/keys';
import { Leaders } from '@/fan/Leaders';
import { PageHead } from '@/fan/PageHead';
import { Pick } from '@/fan/Pick';
import { Sections } from '@/fan/Sections';
import { MatchSection, MoreButton } from '@/fan/MatchSection';
import { Missing } from '@/fan/Missing';
import { standIn, staleSince, useSite } from '@/fan/SitePage';
import { Table } from '@/fan/Table';
import { useCached, type Cached } from '@/fan/useCached';
import { useFixtures } from '@/fan/useFixtures';
import { useNow } from '@/fan/useNow';
import { usePages } from '@/fan/usePages';
import { usePull } from '@/fan/usePull';
import { useWhen } from '@/fan/when';
import { useI18n, writeDate } from '@/i18n';
import { Empty, ListRow, Screen, Text } from '@/ui';

type Section = 'matches' | 'tables' | 'leaders' | 'news';
/** Side by side; what does not fit goes to the next line. */
const LINE = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const;
const postSlugOf = ({ slug }: PublicNewsListItem): string => slug;

/** The page of a club, league or federation. */
export default function OrgPage() {
  const params = useLocalSearchParams();
  const slug = isSlug(params.slug) ? params.slug : null;
  const { t } = useI18n();
  const { site: api } = useFan();
  const now = useNow();
  const when = useWhen();
  const router = useRouter();
  const [section, setSection] = useState<Section>('matches');
  const [view, setView] = useState<ListView>('upcoming');
  const [counted, setCounted] = useState<keyof StandingsTables>('overall');
  const { fontScale } = useWindowDimensions();
  /** Null until one is chosen: all of them, or the first for what needs a single one. */
  const [chosen, setChosen] = useState<string | null>(null);

  const site = useSite(slug);
  const competitions = useCached<PublicCompetition[]>(slug && keys.competitions(slug), () =>
    api(slug ?? '').competitions(),
  );
  const options = divisionsOf(competitions.data ?? []);
  const known = options.some(({ id }) => id === chosen) ? chosen : null;
  const one = known ?? options[0]?.id ?? null;
  const on = (wanted: Section): string | null => (section === wanted ? slug : null);

  const matches = useFixtures(on('matches'), known === null ? {} : { divisionId: known }, view);
  const table = useCached<PublicStandings>(
    on('tables') && one && keys.standings(slug ?? '', one),
    () => api(slug ?? '').standings(one ?? ''),
  );
  const leaders = useCached<PublicLeaders>(
    on('leaders') && one && keys.leaders(slug ?? '', one),
    () => api(slug ?? '').leaders(one ?? ''),
  );
  const news = usePages<PublicNewsListItem>(
    on('news') && keys.news(slug ?? ''),
    (cursor) => api(slug ?? '').news({ cursor }),
    postSlugOf,
  );
  const shown = { matches: matches.first, tables: table, leaders, news: news.first }[section];
  const refreshShown = {
    matches: matches.refresh,
    news: news.refresh,
    tables: null,
    leaders: null,
  }[section];
  const pull = usePull(site.loading || shown.loading, () => {
    site.refresh();
    competitions.refresh();
    (refreshShown ?? shown.refresh)();
  });

  if (slug === null) {
    return (
      <Screen>
        <Missing what="link" />
      </Screen>
    );
  }
  const instead = standIn([site], 'org');
  if (instead || !site.data) return instead;
  const { name, type, logoUrl, timezone, tagline, about } = site.data;

  return (
    <Screen refreshControl={pull}>
      {/* Close together, so that the first match or row is in the upper half of a phone. */}
      <View style={{ gap: 10 }}>
        <PageHead name={name} logoUrl={logoUrl}>
          <Text kind="small" muted numberOfLines={fontScale > 1.4 ? undefined : 1}>
            {[t(`orgs.type.${type}`), tagline].filter(Boolean).join(' · ')}
          </Text>
        </PageHead>
        <Freshness since={staleSince([site, competitions, shown])} />
        {competitions.data && (
          <FollowOrg slug={slug} name={name} competitions={competitions.data} />
        )}
        <Sections
          label={t('mobile.org.sections')}
          value={section}
          onChange={setSection}
          options={[
            { key: 'matches', label: t('mobile.org.matches') },
            { key: 'tables', label: t('mobile.org.tables') },
            { key: 'leaders', label: t('mobile.org.leaders') },
            { key: 'news', label: t('mobile.org.news') },
          ]}
        />
        {section === 'matches' && (
          <View style={LINE}>
            <Choice
              label={t('mobile.org.whichMatches')}
              value={view}
              onChange={setView}
              options={[
                { key: 'upcoming', label: t('mobile.org.upcoming') },
                { key: 'results', label: t('mobile.org.results') },
              ]}
            />
            <DivisionPicker all options={options} value={known} onChange={setChosen} />
          </View>
        )}
        {section !== 'matches' && section !== 'news' && one !== null && (
          <View style={LINE}>
            <DivisionPicker options={options} value={one} onChange={setChosen} />
            {section === 'tables' && (
              <Pick
                title={t('mobile.org.whichTable')}
                value={counted}
                onChange={setCounted}
                basis={105}
                options={[
                  { key: 'overall', label: t('standings.overall') },
                  { key: 'home', label: t('standings.home') },
                  { key: 'away', label: t('standings.away') },
                ]}
              />
            )}
          </View>
        )}
        {section === 'matches' && (
          <MatchSection
            slug={slug}
            timezone={timezone}
            pages={matches}
            now={now}
            none={t(view === 'upcoming' ? 'public.noUpcoming' : 'public.noResults')}
          />
        )}
        {section === 'tables' && (
          <ByDivision competitions={competitions} one={one} answer={table}>
            {(standings) => <Table slug={slug} standings={standings} view={counted} />}
          </ByDivision>
        )}
        {section === 'leaders' && (
          <ByDivision competitions={competitions} one={one} answer={leaders}>
            {(boards) => <Leaders slug={slug} leaders={boards} />}
          </ByDivision>
        )}
      </View>
      {section === 'news' && (
        <View>
          {news.first.data === null &&
            (news.first.failure === null ? <Waiting /> : <Unloaded onRetry={news.refresh} />)}
          {news.first.data !== null && news.items.length === 0 && (
            <Text muted>{t('public.noNews')}</Text>
          )}
          {news.items.map((post) => (
            <NewsRow
              key={post.slug}
              post={post}
              date={when(post.publishedAt, timezone, now).date}
              onPress={() => router.push(`/news/${slug}/${post.slug}`)}
            />
          ))}
          <MoreButton more={news.more} onPress={news.loadMore} />
        </View>
      )}
      {(tagline || about) && (
        <View style={{ gap: 8 }}>
          <Text kind="heading" accessibilityRole="header">
            {t('public.about')}
          </Text>
          {tagline && <Text>{tagline}</Text>}
          {about && <Text>{about}</Text>}
        </View>
      )}
    </Screen>
  );
}

/** What there is for one division at a time. */
function ByDivision<T>(props: {
  competitions: Cached<unknown>;
  one: string | null;
  answer: Cached<T>;
  children: (data: T) => React.ReactNode;
}) {
  const { competitions, one, answer, children } = props;
  const { t } = useI18n();
  if (competitions.data === null) {
    if (competitions.failure === null) return <Waiting />;
    return <Unloaded onRetry={competitions.refresh} />;
  }
  if (one === null) return <Text muted>{t('public.noTables')}</Text>;
  return (
    <>
      {answer.data !== null && children(answer.data)}
      {answer.data === null && answer.failure === null && <Waiting />}
      {answer.data === null && answer.failure === 'unreachable' && (
        <Unloaded onRetry={answer.refresh} />
      )}
      {answer.data === null && answer.failure === 'missing' && (
        <Empty title={t('mobile.missing.division')} text={t('mobile.missing.gone')} />
      )}
    </>
  );
}

function NewsRow(props: { post: PublicNewsListItem; date: string; onPress: () => void }) {
  const { post, date, onPress } = props;
  const { locale } = useI18n();
  return (
    <ListRow
      title={post.title}
      subtitle={`${writeDate(locale, date)}\n${post.excerpt}`}
      accessibilityLabel={[post.title, writeDate(locale, date), post.excerpt].join(', ')}
      onPress={onPress}
    />
  );
}
