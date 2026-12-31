import { verificationOf } from '@ss/sdk';
import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import { useI18n } from '@/i18n';
import { ClockFace } from '@/scoring/ClockBar';
import { Tag } from '@/scoring/MatchRow';
import { GAP, TARGET, usePalette } from '@/theme';
import { Text } from '@/ui';
import { sportOf, type Known } from './book';
import { steadyNow } from './steady';
import { useWhen } from './when';
import { periodWords, scoreOf, statusWords, versus } from './words';

export interface MatchCardProps {
  slug: string;
  timezone: string;
  match: Known;
  now: number;
  /** Where matches of several organisations are listed. */
  org?: string;
}

/** One match in a list: who, the score, when, and how it stands. */
export function MatchCard({ slug, timezone, match, now, org }: MatchCardProps) {
  const { t } = useI18n();
  const c = usePalette();
  const router = useRouter();
  const when = useWhen();
  const { fixture, clock } = match;
  const { id, home, away, kickoffAt, venue, competitionName, divisionName, status } = fixture;
  const live = status === 'LIVE';
  const score = scoreOf(fixture);
  // That a result is confirmed is for the page of the match: a list says what may still change.
  const open = verificationOf(fixture) === 'provisional';
  const statusText = open ? t('public.provisional') : statusWords(t, fixture, now);
  const period = periodWords(t, match);
  const { text: time, zone } = when(kickoffAt, timezone, now);
  const place = [org, competitionName, divisionName, venue?.name].filter(Boolean);
  const def = sportOf(fixture.sport);
  const label = [
    versus(t, fixture),
    score && t('fixtures.score', score),
    open && t('public.fullTime'),
    statusText,
    period,
    time,
    zone,
    ...place,
  ]
    .filter(Boolean)
    .join(', ');

  const team = (name: string, points: number | undefined) => (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Text kind="strong" style={{ flex: 1 }}>
        {name}
      </Text>
      {points !== undefined && (
        <Text kind="strong" style={{ fontVariant: ['tabular-nums'] }}>
          {points}
        </Text>
      )}
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t('mobile.fixture.open')}
      onPress={() => router.push(`/match/${slug}/${id}`)}
      style={({ pressed }) => ({
        gap: 2,
        minHeight: 72,
        minWidth: TARGET,
        paddingVertical: 14,
        paddingRight: GAP,
        // The bar of a live match takes its place.
        paddingLeft: live ? GAP - 6 : GAP,
        borderLeftWidth: live ? 6 : 0,
        borderLeftColor: c.danger,
        borderBottomWidth: 1,
        borderBottomColor: c.line,
        backgroundColor: pressed ? c.pressed : c.background,
      })}
    >
      {team(home.name, score?.home)}
      {team(away.name, score?.away)}
      {statusText && (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            paddingVertical: 6,
          }}
        >
          <Tag
            text={statusText}
            ground={live ? c.danger : c.surface}
            ink={live ? c.onDanger : c.text}
            icon={live ? 'radio-outline' : undefined}
          />
          {period && <Text kind="small">{period}</Text>}
          {def && clock && (
            <ClockFace
              def={def}
              clock={clock}
              now={steadyNow}
              style={{ fontSize: 17, lineHeight: 23 }}
            />
          )}
        </View>
      )}
      <Text kind="small">{[time, zone].filter(Boolean).join(' · ')}</Text>
      <Text kind="small" muted>
        {place.join(' · ')}
      </Text>
    </Pressable>
  );
}
