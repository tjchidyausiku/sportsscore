import { actsForAll, recordsHere } from '@ss/scoring';
import { useLocalSearchParams, useRouter } from 'expo-router';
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
import { Banner, Button, Empty, Screen } from '@/ui';
import { useOnline } from '@/useOnline';
import {
  countsOf,
  heldBy,
  isDenied,
  lastAction,
  type OpenMatch,
  type OpenMatchState,
} from './openMatch';
import { closureOf, findEvent, isSettled, type Side } from './rules';
import { isClockHere, otherClockPhone } from './seating';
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
  const view = useMemo(
    () => viewOf(open, state, { online, userId }),
    [open, state, online, userId],
  );

  if (!view) return <NoMatch state={state} onRetry={() => void open.load()} />;
  return <MatchContext.Provider value={view}>{props.children}</MatchContext.Provider>;
}

function seatView(state: OpenMatchState): SeatView | null {
  const { pack, match, phone, stranded, localClock, clockLost, heardAt } = state;
  if (!pack || !match || !phone) return null;
  const { deviceId, sides } = phone;
  const denied = isDenied(state);
  const settled = isSettled(match, actsForAll(pack));
  const records = (side: Side) =>
    sides !== null && !denied && !settled && recordsHere(pack, phone, side);
  return {
    ...{ deviceId, sides, records, clockLost, denied, heardAt },
    chosen: (state.chosen ?? []).length > 0,
    setsLineup: (side) => !settled && (pack.mySides.includes(side) || records(side)),
    clock: !denied && sides !== null && isClockHere({ pack, phone }, state.clockWanted),
    clockHolder: otherClockPhone(pack, deviceId)?.name ?? null,
    alone: localClock !== null && match.clock === localClock,
    isTheirs: (event) =>
      findEvent(match, event)?.mine === false ||
      stranded.some(({ opIds }) => opIds.some((id) => id === event.opId)),
    strandedOf: (what) => stranded.find((s) => s.of === what)?.opIds.length ?? 0,
  };
}

function viewOf(
  open: OpenMatch,
  state: OpenMatchState,
  { online, userId }: { online: boolean; userId: string },
): MatchView | null {
  const { pack, def, match, own, mine } = state;
  const seat = seatView(state);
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
    userId,
    closure: closureOf(match, mayRecord, actsForAll(pack)),
    choose: open.choose,
    runClock: open.runClock,
    goAlone: open.goAlone,
    discard: open.discard,
    clockLostSeen: open.clockLostSeen,
    record: open.record,
    act: open.act,
    correct: open.correct,
    undo: open.undo,
    sign: open.sign,
    refereeSign: open.refereeSign,
    last: lastAction(match, mine),
    undone: state.undone,
    unsaved: state.unsaved,
    broken: state.broken || state.failure === 'storage',
    mine,
    sync: {
      online,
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
  const router = useRouter();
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
        <>
          <Banner tone="error" text={t('mobile.match.forbidden')} />
          <Button
            kind="secondary"
            label={t('mobile.join.title')}
            onPress={() => router.navigate('/join')}
          />
        </>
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
