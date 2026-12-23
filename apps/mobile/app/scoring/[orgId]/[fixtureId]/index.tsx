import { localParts } from '@ss/core';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { useI18n, writeDate } from '@/i18n';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { SIDES } from '@/scoring/rules';
import { SyncBadge } from '@/scoring/SyncBadge';
import { useMatch } from '@/scoring/useMatch';
import { useWords } from '@/scoring/words';
import { Button, ListRow, Screen, TeamBadge, Text } from '@/ui';

export default matchScreen(Match);

/** The match as it is on this phone, and what can be done with it. */
function Match({ fixtureId }: { fixtureId: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const { match, pack, sync, closure } = view;
  const { fixture, timezone, orgId } = pack;
  const { date, time } = localParts(new Date(fixture.kickoffAt), timezone);
  const started = match.status !== 'SCHEDULED' || match.clock.period > 0;

  const lineups = SIDES.map((side) => {
    const entries = match.lineups[side];
    const starting = entries.filter((e) => e.starter).length;
    return entries.length === 0
      ? t('mobile.match.lineupNone', { team: words.team(side) })
      : t('mobile.match.lineup', {
          team: words.team(side),
          starting,
          bench: entries.length - starting,
        });
  }).join('\n');

  return (
    <Screen>
      <SyncBadge sync={sync} words={words} />
      <MatchNotices view={view} />
      <View accessible accessibilityLabel={started ? words.score : undefined} style={{ gap: 12 }}>
        {SIDES.map((side) => (
          <View key={side} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <TeamBadge name={words.team(side)} size={48} />
            <Text kind="title" style={{ flex: 1 }}>
              {words.team(side)}
            </Text>
            {started && (
              <Text kind="title" style={{ fontVariant: ['tabular-nums'] }}>
                {match.score[side]}
              </Text>
            )}
          </View>
        ))}
      </View>
      {closure !== 'role' && closure !== 'notPlayable' && (
        <Button
          label={t(closure === null ? 'mobile.match.score' : 'mobile.match.correct')}
          onPress={() => router.navigate(`/scoring/${orgId}/${fixtureId}/live`)}
        />
      )}
      <View>
        <ListRow
          title={t('mobile.match.lineups')}
          subtitle={lineups}
          onPress={() => router.navigate(`/scoring/${orgId}/${fixtureId}/lineups`)}
        />
        <ListRow
          title={t('mobile.match.kickoff')}
          subtitle={[`${writeDate(locale, date)}, ${time}`, fixture.venue?.name]
            .filter(Boolean)
            .join(' · ')}
        />
      </View>
    </Screen>
  );
}
