import { useKeepAwake } from 'expo-keep-awake';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '@/i18n';
import { ActionPad } from '@/scoring/ActionPad';
import { ClockControls, ClockFace } from '@/scoring/ClockBar';
import { LastAction } from '@/scoring/LastAction';
import { matchScreen } from '@/scoring/MatchGate';
import { ClosedNotice, MatchNotices, useNotices } from '@/scoring/MatchNotices';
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

/**
 * What the scorer uses during the match. Clock and score stay, the rest scrolls. What arrives by
 * itself never moves a button, or a tap would land on another one: the state of sending has a
 * line of a set height, and the notices stand below the part that scrolls.
 */
function Live({ fixtureId }: { fixtureId: string }) {
  const { t } = useI18n();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const c = usePalette();
  const { bottom } = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const large = fontScale > LARGE_TEXT;
  useKeepAwake();

  const { closure, unsaved } = view;
  const alarm = t('mobile.live.unsaved');
  const texts = useNotices(view).map((notice) => notice.text);
  if (unsaved) texts.unshift(alarm);
  useAnnouncements(view, words, texts);
  const noticed = texts.length > 0;
  /** How high the notices are, or were last, and how high they have been at most. */
  const [room, setRoom] = useState({ now: 0, most: 0 });

  // A match that is over is corrected in its timeline, where no stray tap changes it.
  const undoable = closure === null;
  const footer = !large && undoable && (view.last !== null || view.undone !== null);
  return (
    <Screen scroll={false}>
      <Header view={view} words={words} large={large} />
      <ScrollView
        contentContainerStyle={{
          gap: GAP,
          padding: GAP,
          // When a notice goes, the page gets its room. Without as much more to scroll, a page
          // that was scrolled to its end would then move down.
          paddingBottom: GAP + bottom + room.most - (noticed ? room.now : 0),
        }}
      >
        <ClosedNotice view={view} />
        {closure === null && <ClockControls view={view} words={words} />}
        {takesActions(closure) && (closure === null || view.match.clock.period > 0) && (
          <ActionPad view={view} words={words} stacked={large} />
        )}
        {large && undoable && <LastAction view={view} words={words} />}
        <TimelineList view={view} words={words} />
      </ScrollView>
      {noticed && (
        <ScrollView
          testID="notices"
          // With large text a notice may be longer than this: it scrolls.
          style={{ flexGrow: 0, flexShrink: 0, maxHeight: height * (large ? 0.25 : 0.4) }}
          contentContainerStyle={{
            gap: 8,
            paddingHorizontal: GAP,
            paddingTop: 8,
            paddingBottom: 8 + (footer ? 0 : bottom),
          }}
          onLayout={({ nativeEvent: { layout } }) =>
            setRoom(({ most }) => ({ now: layout.height, most: Math.max(most, layout.height) }))
          }
        >
          {unsaved && <Banner tone="error" text={alarm} />}
          <MatchNotices view={view} closed={false} />
        </ScrollView>
      )}
      {!large && undoable && (
        <LastAction
          view={view}
          words={words}
          style={{
            paddingHorizontal: GAP,
            paddingTop: 8,
            paddingBottom: 8 + bottom,
            borderTopWidth: 1,
            borderTopColor: c.line,
          }}
        />
      )}
    </Screen>
  );
}

function Header(props: { view: MatchView; words: Words; large: boolean }) {
  const { view, words, large } = props;
  const { t } = useI18n();
  const c = usePalette();
  const { match, def } = view;
  const { clock, score } = match;
  const over = match.status === 'COMPLETED';
  const status = over ? t('fixtures.status.COMPLETED') : words.clock(clock);
  const team = (side: 'home' | 'away') => (
    <View style={{ flex: 1, alignItems: 'center' }}>
      <Text numberOfLines={1} kind="small" style={{ fontWeight: '600' }}>
        {words.team(side)}
      </Text>
      <Text
        numberOfLines={1}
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
          // Beside a clock in large letters nothing else fits.
          flexWrap: large ? 'wrap' : 'nowrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          columnGap: 12,
        }}
      >
        <ClockFace def={def} clock={clock} />
        {/* Two lines are as high as the clock. */}
        <Text kind="small" numberOfLines={2} style={{ flexShrink: 1 }}>
          {status}
        </Text>
      </View>
      <SyncBadge view={view} words={words} />
    </View>
  );
}

/** Reads out what changed for somebody who cannot see the screen, or is not looking at it. */
function useAnnouncements({ undone }: MatchView, { score, event }: Words, notices: string[]): void {
  const { t } = useI18n();
  const before = useRef({ score, undone, notices });
  useEffect(() => {
    const last = before.current;
    before.current = { score, undone, notices };
    const news = [
      undone && undone !== last.undone && t('mobile.live.undone', { action: event(undone) }),
      score !== last.score && score,
      // Android reads a new banner out by itself.
      ...(Platform.OS === 'ios' ? notices.filter((text) => !last.notices.includes(text)) : []),
    ].filter(Boolean);
    if (news.length > 0) AccessibilityInfo.announceForAccessibility(news.join('. '));
  }, [score, undone, notices, event, t]);
}
