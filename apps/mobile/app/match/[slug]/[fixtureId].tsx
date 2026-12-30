import type { PublicMatch } from '@ss/sdk';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useFan } from '@/AppProvider';
import type { Known } from '@/fan/book';
import { FollowButton } from '@/fan/FollowButton';
import { Freshness } from '@/fan/Freshness';
import { isId, isSlug } from '@/fan/ids';
import { keys } from '@/fan/keys';
import { Lineups } from '@/fan/Lineups';
import { MatchCard } from '@/fan/MatchCard';
import { Missing } from '@/fan/Missing';
import { Scoreboard } from '@/fan/Scoreboard';
import { standIn, staleSince, useSite } from '@/fan/SitePage';
import { Timeline } from '@/fan/Timeline';
import { useCached } from '@/fan/useCached';
import { isDue, useLive, useNewest } from '@/fan/useLive';
import { useNow } from '@/fan/useNow';
import { usePull } from '@/fan/usePull';
import { useScoreNews } from '@/fan/useScoreNews';
import { useWhen } from '@/fan/when';
import { scoreWords, versus } from '@/fan/words';
import { useI18n } from '@/i18n';
import { GAP } from '@/theme';
import { Screen, Text } from '@/ui';

export default function MatchPage() {
  const params = useLocalSearchParams();
  const valid = isSlug(params.slug) && isId(params.fixtureId);
  const slug = valid ? (params.slug as string) : null;
  const id = valid ? (params.fixtureId as string) : '';
  const { t } = useI18n();
  const { site: api } = useFan();
  const now = useNow();
  const site = useSite(slug);
  const match = useCached<PublicMatch>(slug && keys.match(slug, id), () =>
    api(slug ?? '').fixture(id),
  );
  const newest = useNewest();
  const known: Known | null = match.data && newest(match.data);
  useLive(slug ?? '', known && isDue(known.fixture, now) ? [id] : []);
  useScoreNews(known && scoreWords(t, known.fixture));
  const pull = usePull(match.loading, () => {
    site.refresh();
    match.refresh();
  });

  if (slug === null) {
    return (
      <Screen>
        <Missing what="link" />
      </Screen>
    );
  }
  const instead = standIn([site, match], 'match');
  if (instead || !site.data || !match.data || !known) return instead;
  const { timezone } = site.data;
  const { lineups, timeline, pastMeetings } = match.data;
  const { fixture } = known;
  const over = fixture.status === 'COMPLETED' || fixture.status === 'CANCELLED';
  const played = fixture.live !== null || timeline.length > 0 || fixture.homeResult !== null;

  return (
    <Screen refreshControl={pull}>
      <Text kind="title" accessibilityRole="header">
        {versus(t, fixture)}
      </Text>
      <Freshness since={staleSince([site, match])} />
      <Scoreboard slug={slug} match={known} now={now} />
      <Facts {...{ fixture, timezone, now, org: site.data.name }} />
      {!over && (
        <FollowButton name={versus(t, fixture)} follow={{ slug, kind: 'FIXTURE', targetId: id }} />
      )}
      {played && <Timeline match={match.data} />}
      {lineups && <Lineups match={match.data} />}
      {!played && !lineups && !over && <Text muted>{t('mobile.fixture.notStarted')}</Text>}
      {pastMeetings.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text kind="heading" accessibilityRole="header">
            {t('public.pastMeetings')}
          </Text>
          <View style={{ marginHorizontal: -GAP }}>
            {pastMeetings.map((meeting) => (
              <MatchCard
                key={meeting.id}
                slug={slug}
                timezone={timezone}
                match={newest(meeting)}
                now={now}
              />
            ))}
          </View>
        </View>
      )}
    </Screen>
  );
}

/** When, where, and what the match belongs to. */
function Facts(props: { fixture: Known['fixture']; timezone: string; now: number; org: string }) {
  const { fixture, timezone, now, org } = props;
  const { t } = useI18n();
  const { text, zone } = useWhen()(fixture.kickoffAt, timezone, now);
  const { venue, competitionName, divisionName } = fixture;
  return (
    <View style={{ gap: 4 }}>
      <Text kind="strong">{text}</Text>
      {zone && <Text muted>{zone}</Text>}
      <Text>{venue?.name ?? t('mobile.fixture.noVenue')}</Text>
      {venue?.address && <Text muted>{venue.address}</Text>}
      <Text muted>{[org, competitionName, divisionName].join(' · ')}</Text>
    </View>
  );
}
