import { useKeepAwake } from 'expo-keep-awake';
import { useEffect, useRef, type ComponentRef, type ReactNode } from 'react';
import { AccessibilityInfo, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '@/i18n';
import { ActionPad } from '@/scoring/ActionPad';
import { ClockControls, ClockFace } from '@/scoring/ClockBar';
import { LastAction } from '@/scoring/LastAction';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { takesActions } from '@/scoring/rules';
import { SyncBadge } from '@/scoring/SyncBadge';
import { TimelineList } from '@/scoring/TimelineList';
import { useMatch, type MatchView } from '@/scoring/useMatch';
import { useWords, type Words } from '@/scoring/words';
import { GAP, usePalette } from '@/theme';
import { Banner, Screen, Text } from '@/ui';

export default matchScreen(Live);

/** From this size of text on, half the screen is too narrow for a button. */
const LARGE_TEXT = 1.15;

/** What the scorer uses during the match. Clock and score stay, the rest scrolls. */
function Live({ fixtureId }: { fixtureId: string }) {
  const { t } = useI18n();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const c = usePalette();
  const { bottom } = useSafeAreaInsets();
  const large = useWindowDimensions().fontScale > LARGE_TEXT;
  useKeepAwake();
  useAnnouncements(view, words);

  const { closure, unsaved } = view;
  const alarm = unsaved && <Banner tone="error" text={t('mobile.live.unsaved')} />;
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    // Large text would push everything else out if it stood above the scrolling part.
    if (large && unsaved) page.current?.scrollTo({ y: 0 });
  }, [large, unsaved]);

  // A match that is over is corrected in its timeline, where no stray tap changes it.
  const undo = closure === null && <LastAction view={view} words={words} />;
  return (
    <Screen scroll={false}>
      <Header view={view} words={words} alarm={!large && alarm} />
      <ScrollView
        ref={page}
        contentContainerStyle={{ gap: GAP, padding: GAP, paddingBottom: GAP + bottom }}
      >
        {large && alarm}
        <MatchNotices view={view} />
        {closure === null && <ClockControls view={view} words={words} />}
        {takesActions(closure) && (closure === null || view.match.clock.period > 0) && (
          <ActionPad view={view} words={words} stacked={large} />
        )}
        {large && undo}
        <TimelineList view={view} words={words} />
      </ScrollView>
      {!large && undo && (view.last || view.undone) && (
        <View
          style={{
            paddingHorizontal: GAP,
            paddingTop: 8,
            paddingBottom: 8 + bottom,
            borderTopWidth: 1,
            borderTopColor: c.line,
          }}
        >
          {undo}
        </View>
      )}
    </Screen>
  );
}

function Header(props: { view: MatchView; words: Words; alarm: ReactNode }) {
  const { view, words, alarm } = props;
  const { t } = useI18n();
  const c = usePalette();
  const { match, def, sync } = view;
  const { clock, score } = match;
  const period = clock.period > 0 ? words.period(clock.period) : null;
  const status =
    period === null
      ? t('mobile.clock.notStarted')
      : clock.periodEnded
        ? t('mobile.clock.ended', { period })
        : clock.running
          ? period
          : t('mobile.clock.paused', { period });
  const team = (side: 'home' | 'away') => (
    <View style={{ flex: 1, alignItems: 'center' }}>
      <Text numberOfLines={1} kind="small" style={{ fontWeight: '600' }}>
        {words.team(side)}
      </Text>
      <Text
        style={{ fontSize: 34, lineHeight: 40, fontWeight: '700', fontVariant: ['tabular-nums'] }}
      >
        {score[side]}
      </Text>
    </View>
  );
  return (
    <View
      style={{
        gap: 6,
        paddingHorizontal: GAP,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: c.line,
        backgroundColor: c.surface,
      }}
    >
      <View accessible accessibilityLabel={words.score} style={{ flexDirection: 'row', gap: 12 }}>
        {team('home')}
        {team('away')}
      </View>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          columnGap: 12,
        }}
      >
        <ClockFace def={def} clock={clock} />
        <Text kind="small">{status}</Text>
        <SyncBadge sync={sync} words={words} />
      </View>
      {alarm}
    </View>
  );
}

/** Reads out what changed for somebody who cannot see the screen, or is not looking at it. */
function useAnnouncements({ undone }: MatchView, { score, event }: Words): void {
  const { t } = useI18n();
  const before = useRef({ score, undone });
  useEffect(() => {
    const last = before.current;
    before.current = { score, undone };
    const news = [
      undone && undone !== last.undone && t('mobile.live.undone', { action: event(undone) }),
      score !== last.score && score,
    ].filter(Boolean);
    if (news.length > 0) AccessibilityInfo.announceForAccessibility(news.join('. '));
  }, [score, undone, event, t]);
}
