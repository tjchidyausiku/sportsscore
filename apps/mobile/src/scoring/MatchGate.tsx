import { recordsHere } from '@ss/scoring';
import { useLocalSearchParams } from 'expo-router';
import {
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from 'react';
import { ActivityIndicator } from 'react-native';
import { useOpenMatches, useSession } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { SignInPrompt } from '@/session/SignInPrompt';
import { usePalette } from '@/theme';
import { Banner, Empty, Screen } from '@/ui';
import { useOnline } from '@/useOnline';
import {
  countsOf,
  heldBy,
  isDenied,
  lastAction,
  type OpenMatch,
  type OpenMatchState,
} from './openMatch';
import { closureOf, findEvent, type Side } from './rules';
import { isClockElsewhere, isClockHere } from './seating';
import { MatchContext, type MatchView, type SeatView, type SyncView } from './useMatch';

/** One attempt may fail for any reason. Only then is it worth a word. */
const MANY = 2;

/**
 * Opens the match of the address for the signed-in user and shows the screen in it. It opens
 * from the phone, without a connection, once it was received.
 */
export function matchScreen(Content: ComponentType<{ fixtureId: string }>) {
  return function MatchRoute() {
    const { user } = useSession();
    const { orgId, fixtureId } = useLocalSearchParams<{ orgId: string; fixtureId: string }>();
    if (!user) return <SignInPrompt />;
    return (
      <Gate key={fixtureId} userId={user.id} orgId={orgId} fixtureId={fixtureId}>
        <Content fixtureId={fixtureId} />
      </Gate>
    );
  };
}

function Gate(props: { userId: string; orgId: string; fixtureId: string; children: ReactNode }) {
  const { userId, orgId, fixtureId } = props;
  const matches = useOpenMatches();
  const open = useMemo(
    () => matches.get(userId, orgId, fixtureId),
    [matches, userId, orgId, fixtureId],
  );
  const state = useSyncExternalStore(open.subscribe, open.state);
  const online = useOnline();
  useEffect(() => open.connection(online), [online, open]);
  const view = useMemo(() => viewOf(open, state, online), [open, state, online]);

  if (!view) return <NoMatch state={state} onRetry={() => void open.load()} />;
  return <MatchContext.Provider value={view}>{props.children}</MatchContext.Provider>;
}

function seatView(state: OpenMatchState, online: boolean): SeatView | null {
  const { pack, match, phone, stranded, localClock, clockLost, heardAt } = state;
  if (!pack || !match || !phone) return null;
  const { deviceId, sides } = phone;
  const { clockPhone } = match;
  const denied = isDenied(state);
  const records = (side: Side) => sides !== null && !denied && recordsHere(pack, phone, side);
  return {
    ...{ deviceId, online, sides, records, clockLost, denied, heardAt },
    chosen: (state.chosen ?? []).length > 0,
    setsLineup: (side) => pack.mySides.includes(side) || records(side),
    clock: !denied && sides !== null && isClockHere({ pack, phone }, state.clockWanted),
    clockHolder: isClockElsewhere(pack, deviceId) ? (clockPhone?.name ?? '') : null,
    alone: localClock !== null && match.clock === localClock,
    isTheirs: (event) =>
      findEvent(match, event)?.mine === false ||
      stranded.some(({ opIds }) => opIds.some((id) => id === event.opId)),
    strandedOf: (side) => stranded.find((s) => s.side === side)?.opIds.length ?? 0,
  };
}

function viewOf(open: OpenMatch, state: OpenMatchState, online: boolean): MatchView | null {
  const { pack, def, match, own, mine } = state;
  const seat = seatView(state, online);
  if (!pack || !def || !match || !own || !seat) return null;
  const waiting = seat.denied ? 0 : countsOf(state).length;
  const blocked = state.blocked === 'signedOut' ? state.blocked : null;
  const held = heldBy(state);
  let trouble: SyncView['trouble'] = null;
  if (held !== null) trouble = blocked;
  else if (waiting > 0) {
    if (!online) trouble = 'offline';
    else if (state.unanswered >= MANY) trouble = 'unreachable';
    else trouble = blocked;
  }
  const mayRecord = pack.mySides.length > 0 || (seat.sides ?? []).length > 0;
  return {
    match,
    own,
    pack,
    def,
    seat,
    closure: closureOf(match, mayRecord),
    choose: open.choose,
    runClock: open.runClock,
    goAlone: open.goAlone,
    discard: open.discard,
    clockLostSeen: open.clockLostSeen,
    record: open.record,
    act: open.act,
    correct: open.correct,
    undo: open.undo,
    last: lastAction(match, mine),
    undone: state.undone,
    unsaved: state.unsaved,
    broken: state.broken || state.failure === 'storage',
    mine,
    sync: {
      waiting,
      others: state.others,
      problems: state.problems,
      trouble,
      held,
      dismiss: open.dismiss,
    },
    old: state.failure === 'offline' || state.failure === 'forbidden' ? state.failure : null,
    reload: () => void open.load(),
  };
}

/** Before there is a match to show, or why there is none. */
function NoMatch({ state, onRetry }: { state: OpenMatchState; onRetry: () => void }) {
  const { t } = useI18n();
  const c = usePalette();
  const { failure, pack } = state;
  const retry = { label: t('mobile.tryAgain'), onPress: onRetry };
  return (
    <Screen>
      {pack ? (
        <Banner tone="error" text={t('mobile.match.unknownSport')} />
      ) : failure === null ? (
        <ActivityIndicator
          size="large"
          color={c.link}
          accessibilityLabel={t('mobile.working')}
          style={{ padding: 48 }}
        />
      ) : failure === 'forbidden' ? (
        <Banner tone="error" text={t('mobile.match.forbidden')} />
      ) : failure === 'storage' ? (
        <Banner tone="error" text={t('mobile.storageFailed')} action={retry} />
      ) : (
        <Empty
          icon="cloud-offline-outline"
          title={t('mobile.match.notSaved')}
          text={t('mobile.match.notSavedText')}
          action={retry}
        />
      )}
    </Screen>
  );
}
