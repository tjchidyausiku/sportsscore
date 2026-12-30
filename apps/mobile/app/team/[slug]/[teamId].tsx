import type { PublicTeam } from '@ss/sdk';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useFan } from '@/AppProvider';
import { FollowButton } from '@/fan/FollowButton';
import { Freshness } from '@/fan/Freshness';
import { isId, isSlug } from '@/fan/ids';
import { keys } from '@/fan/keys';
import { MatchSection } from '@/fan/MatchSection';
import { Missing } from '@/fan/Missing';
import { standIn, staleSince, useSite } from '@/fan/SitePage';
import { useCached } from '@/fan/useCached';
import { useFixtures } from '@/fan/useFixtures';
import { useNow } from '@/fan/useNow';
import { usePull } from '@/fan/usePull';
import { playerWords, positionWords, teamDetail } from '@/fan/words';
import { useI18n } from '@/i18n';
import { ListRow, Screen, TeamBadge, Text } from '@/ui';

export default function TeamPage() {
  const params = useLocalSearchParams();
  const valid = isSlug(params.slug) && isId(params.teamId);
  const slug = valid ? (params.slug as string) : null;
  const id = valid ? (params.teamId as string) : '';
  const { t } = useI18n();
  const { site: api } = useFan();
  const now = useNow();
  const site = useSite(slug);
  const team = useCached<PublicTeam>(slug && keys.team(slug, id), () => api(slug ?? '').team(id));
  const next = useFixtures(slug, { teamId: id }, 'upcoming');
  const results = useFixtures(slug, { teamId: id }, 'results');
  const pull = usePull(team.loading || next.first.loading, () => {
    for (const { refresh } of [site, team, next, results]) refresh();
  });

  if (slug === null) {
    return (
      <Screen>
        <Missing what="link" />
      </Screen>
    );
  }
  const instead = standIn([site, team], 'team');
  if (instead || !site.data || !team.data) return instead;
  const { name, logoUrl, homeVenue, squad, divisions, sport } = team.data;
  const plays = divisions.filter(({ current }) => current);
  const list = { slug, timezone: site.data.timezone, now };

  return (
    <Screen refreshControl={pull}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <TeamBadge name={name} logoUrl={logoUrl} size={56} />
        <View style={{ flex: 1 }}>
          <Text kind="title" accessibilityRole="header">
            {name}
          </Text>
          <Text muted>
            {[site.data.name, teamDetail(t, team.data)].filter(Boolean).join(' · ')}
          </Text>
        </View>
      </View>
      {homeVenue && <Text>{t('mobile.team.home', { venue: homeVenue.name })}</Text>}
      <Freshness since={staleSince([site, team, next.first, results.first])} />
      <FollowButton name={name} follow={{ slug, kind: 'TEAM', targetId: id }} />
      <MatchSection
        {...list}
        title={t('mobile.home.next')}
        pages={next}
        none={t('public.noUpcoming')}
      />
      <MatchSection
        {...list}
        title={t('mobile.home.results')}
        pages={results}
        none={t('public.noResults')}
      />
      {squad && squad.length > 0 && (
        <View>
          <Text kind="heading" accessibilityRole="header">
            {t('mobile.team.squad')}
          </Text>
          {squad.map(({ player, shirtNumber, position }) => (
            <ListRow
              key={player.id}
              title={playerWords(t, player, shirtNumber)}
              subtitle={positionWords(t, sport, position) ?? undefined}
            />
          ))}
        </View>
      )}
      {plays.length > 0 && (
        <View>
          <Text kind="heading" accessibilityRole="header">
            {t('mobile.team.plays')}
          </Text>
          {plays.map(({ id: divisionId, competitionName, name: division, seasonName }) => (
            <ListRow
              key={divisionId}
              title={t('mobile.org.divisionSeason', {
                competition: competitionName,
                division,
                season: seasonName,
              })}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}
