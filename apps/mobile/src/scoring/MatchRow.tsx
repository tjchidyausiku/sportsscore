import { localParts } from '@ss/core';
import { useRouter } from 'expo-router';
import { Pressable, View } from 'react-native';
import { useI18n } from '@/i18n';
import { GAP, TARGET, usePalette } from '@/theme';
import { Icon, Text, type IconName } from '@/ui';
import type { ListedMatch } from './matches';

export function Tag(props: { text: string; ground: string; ink: string; icon?: IconName }) {
  const { text, ground, ink, icon } = props;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        backgroundColor: ground,
      }}
    >
      {icon && <Icon name={icon} size={16} color={ink} />}
      <Text kind="small" color={ink} style={{ fontWeight: '700' }}>
        {text}
      </Text>
    </View>
  );
}

export interface MatchRowProps {
  match: ListedMatch;
  /** Actions of this match that wait to be sent. */
  unsent: number;
  /** That it was finished is one of them. */
  finished?: boolean;
  /** Actions of this match that the server refused. */
  problems: number;
  /** For someone in more than one organisation. */
  showOrg: boolean;
}

/** One line of the fixture sheet: when, who, where, and what stands out about it. */
export function MatchRow(props: MatchRowProps) {
  const { match, unsent, finished = false, problems, showOrg } = props;
  const { org, fixture } = match;
  const { t } = useI18n();
  const c = usePalette();
  const router = useRouter();
  const { home, away, status, homeResult, awayResult } = fixture;
  /** Here it is over, whatever the server still says. */
  const over = finished && unsent > 0 && status !== 'COMPLETED';
  const live = status === 'LIVE' && !over;
  const { time } = localParts(new Date(fixture.kickoffAt), org.timezone);
  const place = [
    showOrg ? org.name : null,
    fixture.competitionName,
    fixture.divisionName,
    fixture.venue?.name,
  ].filter(Boolean);
  // That it was called off is why its end waits.
  const plain = status === 'SCHEDULED' || (over && status === 'LIVE');
  const statusText = plain ? null : t(`fixtures.status.${status}`);
  const unsentText =
    unsent > 0
      ? t(over ? 'mobile.matches.finishedUnsent' : 'mobile.matches.unsent', { count: unsent })
      : null;
  const problemsText = problems > 0 ? t('mobile.matches.problems', { count: problems }) : null;
  const score =
    homeResult && awayResult
      ? t('fixtures.score', { home: homeResult.score, away: awayResult.score })
      : null;
  const label = [
    t('fixtures.versus', { home: home.name, away: away.name }),
    score,
    time,
    statusText,
    unsentText,
    problemsText,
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
      accessibilityHint={t('mobile.matches.open')}
      onPress={() => router.navigate(`/scoring/${org.id}/${fixture.id}`)}
      style={({ pressed }) => ({
        flexDirection: 'row',
        gap: 14,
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
      <Text kind="strong" style={{ minWidth: 48, fontVariant: ['tabular-nums'] }}>
        {time}
      </Text>
      <View style={{ flex: 1, gap: 2 }}>
        {team(home.name, homeResult?.score)}
        {team(away.name, awayResult?.score)}
        <Text kind="small" muted>
          {place.join(' · ')}
        </Text>
        {(statusText || unsentText || problemsText) && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 6 }}>
            {statusText && (
              <Tag
                text={statusText}
                ground={live ? c.danger : c.surface}
                ink={live ? c.onDanger : c.text}
                icon={live ? 'radio-outline' : undefined}
              />
            )}
            {unsentText && (
              <Tag
                text={unsentText}
                ground={c.warning}
                ink={c.onWarning}
                icon="cloud-upload-outline"
              />
            )}
            {problemsText && (
              <Tag
                text={problemsText}
                ground={c.error}
                ink={c.onError}
                icon="alert-circle-outline"
              />
            )}
          </View>
        )}
      </View>
    </Pressable>
  );
}
