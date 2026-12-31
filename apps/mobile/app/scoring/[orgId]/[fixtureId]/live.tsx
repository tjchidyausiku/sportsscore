import { useKeepAwake } from 'expo-keep-awake';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useContext, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '@/i18n';
import { ActionPad } from '@/scoring/ActionPad';
import { ClockControls, ClockFace } from '@/scoring/ClockBar';
import { LastAction } from '@/scoring/LastAction';
import { matchScreen } from '@/scoring/MatchGate';
import { ClosedNotice, useNotices } from '@/scoring/MatchNotices';
import { NoticeArea } from '@/scoring/NoticeArea';
import { noticeLimit, pageEnd, planOf, spaceOf, type Plan } from '@/scoring/room';
import { SIDES, takesActions, type Side } from '@/scoring/rules';
import { SyncBadge } from '@/scoring/SyncBadge';
import { TimelineList } from '@/scoring/TimelineList';
import { useMatch, type MatchView } from '@/scoring/useMatch';
import { useWords, type Words } from '@/scoring/words';
import { GAP, usePalette } from '@/theme';
import { Screen, Text } from '@/ui';

export default matchScreen(Live);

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
  const { height, width, fontScale } = useWindowDimensions();
  const title = useContext(HeaderHeightContext) ?? 0;
  const phone = { height: height - title, width, fontScale, bottom };
  const plan = planOf(phone);
  const layout = [height, width, fontScale].join(' ');
  useKeepAwake();

  const { closure, unsaved } = view;
  const notices = useNotices(view);
  if (unsaved) {
    notices.unshift({ key: 'unsaved', tone: 'error', text: t('mobile.live.unsaved') });
  }
  const texts = notices.map((notice) => notice.text);
  useAnnouncements(view, words, texts);
  /**
   * What was measured in this layout: the room between header and footer, how high the notices
   * are, or were last, and how high they have been at most.
   */
  const [measured, setMeasured] = useState({
    layout,
    space: null as number | null,
    now: 0,
    most: 0,
  });
  const none = { layout, space: null, now: 0, most: 0 };
  const room = measured.layout === layout ? measured : none;
  const measure = (change: (before: typeof measured) => Partial<typeof measured>) =>
    setMeasured((old) => {
      const before = old.layout === layout ? old : none;
      return { ...before, ...change(before) };
    });
  const noticesAre = (now: number) => measure(({ most }) => ({ now, most: Math.max(most, now) }));
  const space = room.space ?? spaceOf(plan, phone);

  // A match that is over is corrected in its timeline, where no stray tap changes it.
  const undoable = closure === null;
  const footer = plan.footer && undoable && (view.last !== null || view.undone !== null);
  const header = <Header view={view} words={words} plan={plan} />;
  return (
    <Screen scroll={false}>
      {plan.header !== 'page' && header}
      <View
        testID="between"
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0 }}
        onLayout={({ nativeEvent }) => {
          const { height: high } = nativeEvent.layout;
          measure(() => ({ space: high }));
        }}
      >
        <ScrollView
          contentContainerStyle={{
            gap: GAP,
            padding: GAP,
            paddingBottom: pageEnd({ ...room, bottom, footer, noticed: notices.length > 0 }),
          }}
          // It is around the panels too: without this the first tap in one only closes the
          // keyboard.
          keyboardShouldPersistTaps="handled"
        >
          {plan.header === 'page' && header}
          <ClosedNotice view={view} />
          {closure === null && <ClockControls view={view} words={words} />}
          {takesActions(closure) && (closure === null || view.match.clock.period > 0) && (
            <ActionPad view={view} words={words} stacked={plan.stacked} />
          )}
          {!plan.footer && undoable && <LastAction view={view} words={words} />}
          <TimelineList view={view} words={words} />
        </ScrollView>
        <NoticeArea
          view={view}
          notices={notices}
          limit={noticeLimit(space, fontScale)}
          bottom={footer ? 0 : bottom}
          layout={layout}
          fontScale={fontScale}
          onHeight={noticesAre}
        />
      </View>
      {plan.footer && undoable && (
        <LastAction
          view={view}
          words={words}
          lines={plan.header === 'row' ? 1 : 2}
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

function Header(props: { view: MatchView; words: Words; plan: Plan }) {
  const { view, words, plan } = props;
  const { t } = useI18n();
  const c = usePalette();
  const { match, def } = view;
  const { clock, score } = match;
  const over = match.status === 'COMPLETED';
  const status = over ? t('fixtures.status.COMPLETED') : words.clock(clock);
  const frame = {
    paddingHorizontal: GAP,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
    backgroundColor: c.surface,
  } as const;
  const digits = { fontWeight: '700', fontVariant: ['tabular-nums'] } as const;

  // In landscape: everything beside each other, the teams in two small lines.
  if (plan.header === 'row') {
    return (
      <View
        key="row"
        testID="header"
        style={{
          ...frame,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 4,
        }}
      >
        <View
          accessible
          accessibilityLabel={words.score}
          style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0 }}
        >
          {SIDES.map((side) => (
            <View key={side} style={{ flexDirection: 'row', gap: 8 }}>
              <Text numberOfLines={1} kind="small" style={{ flexGrow: 1, flexShrink: 1 }}>
                {words.team(side)}
              </Text>
              <Text numberOfLines={1} kind="small" style={digits}>
                {score[side]}
              </Text>
            </View>
          ))}
        </View>
        <ClockFace def={def} clock={clock} />
        <Text kind="small" numberOfLines={2} style={{ flexShrink: 1 }}>
          {status}
        </Text>
        {/* As wide in every state, so that it moves nothing beside it. */}
        <View style={{ width: '36%' }}>
          <SyncBadge view={view} words={words} />
        </View>
      </View>
    );
  }
  const team = (side: Side) => (
    <View key={side} style={{ flex: 1, alignItems: 'center' }}>
      <Text numberOfLines={1} kind="small" style={{ fontWeight: '600' }}>
        {words.team(side)}
      </Text>
      <Text numberOfLines={1} style={{ ...digits, fontSize: 34, lineHeight: 40 }}>
        {score[side]}
      </Text>
    </View>
  );
  const inPage = plan.header === 'page';
  return (
    <View
      key="lines"
      testID="header"
      style={{
        ...frame,
        gap: 6,
        paddingVertical: 8,
        // To the edges of the page around it.
        marginHorizontal: inPage ? -GAP : 0,
        marginTop: inPage ? -GAP : 0,
      }}
    >
      <View accessible accessibilityLabel={words.score} style={{ flexDirection: 'row', gap: 12 }}>
        {SIDES.map(team)}
      </View>
      <View
        style={{
          flexDirection: 'row',
          // Beside a clock in large letters nothing else fits.
          flexWrap: plan.stacked ? 'wrap' : 'nowrap',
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
