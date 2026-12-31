import { verificationOf, type PublicTeamRef } from '@ss/sdk';
import { useRouter } from 'expo-router';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { useI18n } from '@/i18n';
import { ClockFace } from '@/scoring/ClockBar';
import { Tag } from '@/scoring/MatchRow';
import { TARGET, usePalette } from '@/theme';
import { fitNumber, TeamBadge, Text, useRoom } from '@/ui';
import { sportOf, type Known } from './book';
import { steadyNow } from './steady';
import { periodWords, scoreOf, scoreWords, statusWords, teamLabel, versus } from './words';

const PADDING = 12;

/** Who plays, the score, the clock, and how the match stands in words. */
export function Scoreboard({ slug, match, now }: { slug: string; match: Known; now: number }) {
  const { t } = useI18n();
  const c = usePalette();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const { fixture, clock } = match;
  const { home, away, status } = fixture;
  const live = status === 'LIVE';
  const score = scoreOf(fixture);
  const room = useRoom() - 2 * PADDING;
  const scoreText = score && t('fixtures.score', score);
  const number = scoreText ? fitNumber(scoreText, 44, fontScale, room) : undefined;
  const verification = verificationOf(fixture);
  const statusText = verification
    ? `${t('public.fullTime')} · ${t(`public.${verification}`)}`
    : (statusWords(t, fixture, now) ?? (score ? t('fixtures.status.COMPLETED') : null));
  const period = periodWords(t, match);
  const def = sportOf(fixture.sport);
  // Large names need the whole width.
  const stacked = fontScale > 1.4;

  const team = (side: PublicTeamRef) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('mobile.fixture.team', { name: side.name })}
      onPress={() => router.push(`/team/${slug}/${side.id}`)}
      style={({ pressed }) => ({
        flex: stacked ? undefined : 1,
        minHeight: TARGET,
        minWidth: TARGET,
        alignItems: 'center',
        gap: 8,
        padding: 8,
        borderRadius: 10,
        backgroundColor: pressed ? c.pressed : undefined,
      })}
    >
      <TeamBadge name={side.name} logoUrl={side.logoUrl} size={56} />
      <Text kind="strong" style={{ textAlign: 'center' }}>
        {teamLabel(t, side, [home, away])}
      </Text>
    </Pressable>
  );
  return (
    <View style={{ gap: 12, padding: PADDING, borderRadius: 12, backgroundColor: c.surface }}>
      <View style={{ flexDirection: stacked ? 'column' : 'row', gap: 8 }}>
        {team(home)}
        {/* The names stand here once; this is the heading of the page for a screen reader. */}
        <Text
          muted
          accessibilityRole="header"
          accessibilityLabel={versus(t, fixture)}
          style={{ alignSelf: 'center' }}
        >
          {t('mobile.fixture.between')}
        </Text>
        {team(away)}
      </View>
      {score && (
        <View
          testID="score"
          accessible
          accessibilityLabel={scoreWords(t, fixture) ?? undefined}
          style={{ alignItems: 'center' }}
        >
          <Text
            {...number}
            style={[number?.style, { fontWeight: '700', fontVariant: ['tabular-nums'] }]}
          >
            {scoreText}
          </Text>
        </View>
      )}
      {(statusText || period) && (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
          }}
        >
          {statusText && (
            <Tag
              text={statusText}
              ground={live ? c.danger : c.background}
              ink={live ? c.onDanger : c.text}
              icon={live ? 'radio-outline' : undefined}
            />
          )}
          {period && <Text>{period}</Text>}
          {def && clock && <ClockFace def={def} clock={clock} now={steadyNow} room={room} />}
        </View>
      )}
      {verification === 'provisional' && (
        <Text style={{ textAlign: 'center' }}>{t('public.provisionalHint')}</Text>
      )}
    </View>
  );
}
