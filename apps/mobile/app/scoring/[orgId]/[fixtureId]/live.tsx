import type { LocalEvent } from '@ss/scoring';
import { useKeepAwake } from 'expo-keep-awake';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useContext, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '@/i18n';
import { ActionPad } from '@/scoring/ActionPad';
import { ClockControls, ClockFace } from '@/scoring/ClockBar';
import { newsOf } from '@/scoring/flags';
import { LastAction } from '@/scoring/LastAction';
import { matchScreen } from '@/scoring/MatchGate';
import { CLOSED, ClosedNotice, MatchNotices, useNotices } from '@/scoring/MatchNotices';
import { NoticeArea } from '@/scoring/NoticeArea';
import { noticeLimit, pageEnd, planOf, spaceOf, type Plan } from '@/scoring/room';
import { SIDES, takesActions, type Side } from '@/scoring/rules';
import { RunClock } from '@/scoring/RunClock';
import { SideChooser } from '@/scoring/SideChooser';
import { SyncBadge } from '@/scoring/SyncBadge';
import { TimelineList } from '@/scoring/TimelineList';
import { useMatch, type MatchView } from '@/scoring/useMatch';
import { OtherPhone, useQuiet } from '@/scoring/useOtherPhone';
import { useWords, type Words } from '@/scoring/words';
import { GAP, usePalette } from '@/theme';
import { Screen, Text } from '@/ui';

export default matchScreen(Live);

/** More new actions than this at once are only counted. */
const MANY = 3;

function Live({ fixtureId }: { fixtureId: string }) {
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const { sides } = view.seat;
  // From then on the page stays, whatever another phone takes.
  const [begun, setBegun] = useState(false);
  if (!begun && (sides !== null || view.closure === 'role')) setBegun(true);
  if (begun) return <Recording view={view} words={words} />;
  return (
    <Screen>
      <SyncBadge view={view} words={words} />
      <MatchNotices view={view} />
      <SideChooser view={view} onChosen={() => {}} />
    </Screen>
  );
}

/**
 * What the scorer uses during the match. Clock and score stay, the rest scrolls. What arrives by
 * itself never moves a button, or a tap would land on another one: the state of sending has a
 * line of a set height, the notices stand below the part that scrolls, and what another phone
 * takes or ends keeps its place.
 */
function Recording({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const c = usePalette();
  const { bottom } = useSafeAreaInsets();
  const { height, width, fontScale } = useWindowDimensions();
  const title = useContext(HeaderHeightContext) ?? 0;
  const phone = { height: height - title, width, fontScale, bottom };
  const plan = planOf(phone);
  const layout = [height, width, fontScale].join(' ');
  useKeepAwake();

  const { unsaved, record, seat, match } = view;
  useEffect(() => record(), [record]);
  /** As the page was opened. A match that is closed may open again; then it needs its buttons. */
  const [opened, setOpened] = useState({ closure: view.closure, sides: seat.sides ?? [] });
  if (opened.closure !== null && opened.closure !== view.closure) {
    setOpened({ ...opened, closure: view.closure });
  }
  const { closure } = opened;
  const notices = useNotices(view);
  const quiet = useQuiet(view);
  if (view.closure !== null && closure === null && !seat.denied) {
    notices.unshift({ key: 'closed', tone: 'warning', text: t(CLOSED[view.closure]) });
  }
  const isOver = match.status !== 'SCHEDULED' && match.status !== 'LIVE';
  if (quiet && !isOver && !seat.clock && !seat.alone && !seat.denied) {
    notices.push({ key: 'quiet', tone: 'info', text: t('mobile.clock.quiet') });
  }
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
  const [acted, setActed] = useState(false);
  if (!acted && (view.last !== null || view.undone !== null)) setActed(true);
  const footer = plan.footer && undoable && acted;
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
          {closure !== null && <ClosedNotice view={view} />}
          <OtherPhone view={view} sides={opened.sides} />
          {closure === null && (
            <ClockZone view={view} words={words} quiet={quiet} layout={layout} />
          )}
          {takesActions(closure) && (closure === null || view.match.clock.period > 0) && (
            <ActionPad view={view} words={words} stacked={plan.stacked} sides={opened.sides} />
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

/**
 * The buttons of the clock, or the one that brings them here. Another phone may take the clock or
 * end the match at any time: what is below then stays where it is.
 */
function ClockZone(props: { view: MatchView; words: Words; quiet: boolean; layout: string }) {
  const { view, words, quiet, layout } = props;
  const { seat, closure } = view;
  const shows = closure !== null ? 'nothing' : seat.clock ? 'controls' : 'here';
  /** How high it is, and how high it has to stay. In another layout both are new. */
  const [zone, setZone] = useState({ layout, shows, height: 0, least: 0 });
  if (zone.layout !== layout) setZone({ layout, shows, height: 0, least: 0 });
  else if (zone.shows !== shows) {
    // The scorer has the controls after a tap of their own.
    const least = shows === 'controls' ? 0 : Math.max(zone.least, zone.height);
    setZone({ ...zone, shows, least });
  }
  return (
    <View
      testID="clockZone"
      style={{ minHeight: zone.least }}
      onLayout={({ nativeEvent }) => {
        const { height } = nativeEvent.layout;
        setZone((now) => (now.layout === layout ? { ...now, height } : now));
      }}
    >
      {shows === 'controls' && <ClockControls view={view} words={words} />}
      {shows === 'here' && <RunClock view={view} words={words} quiet={quiet} />}
    </View>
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
function useAnnouncements(view: MatchView, words: Words, notices: string[]): void {
  const { undone, match } = view;
  const { score, event, team } = words;
  const { t } = useI18n();
  const before = useRef({ score, undone, notices });
  /** The actions and flags that this page has shown. */
  const known = useRef<Set<string | null> | null>(null);
  useEffect(() => {
    const last = before.current;
    before.current = { score, undone, notices };
    const seen = known.current;
    known.current ??= new Set();
    const idOf = (e: LocalEvent) => e.opId ?? e.eventId;
    // What another phone logged. This one's scorer knows what they did.
    const theirs = seen ? match.timeline.filter((e) => !e.mine && !seen.has(idOf(e))) : [];
    // And what the other team says about the entries here.
    const said = [...newsOf(t, words, view)];
    const flags = seen ? said.flatMap(([id, what]) => (seen.has(id) ? [] : [what])) : [];
    for (const e of match.timeline) known.current.add(idOf(e));
    for (const [id] of said) known.current.add(id);
    const [one] = theirs;
    const entries =
      one && theirs.length > MANY
        ? [t('mobile.live.newEntries', { team: team(one.side), count: theirs.length })]
        : theirs.map((e) => t('mobile.live.actionFor', { team: team(e.side), action: event(e) }));
    const news = [
      ...entries,
      ...flags,
      undone && undone !== last.undone && t('mobile.live.undone', { action: event(undone) }),
      score !== last.score && score,
      // Android reads a new banner out by itself.
      ...(Platform.OS === 'ios' ? notices.filter((text) => !last.notices.includes(text)) : []),
    ].filter(Boolean);
    if (news.length > 0) AccessibilityInfo.announceForAccessibility(news.join('. '));
  }, [score, undone, notices, event, team, match, t, words, view]);
}
