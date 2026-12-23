import { RESULT_ROLES } from '@ss/sdk';
import { useLocalSearchParams } from 'expo-router';
import {
  useEffect,
  useMemo,
  useRef,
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
import { lastAction, type OpenMatch, type OpenMatchState } from './openMatch';
import { closureOf } from './rules';
import { MatchContext, type MatchView, type SyncView } from './useMatch';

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
  const was = useRef(online);
  useEffect(() => {
    if (online && !was.current) open.online();
    was.current = online;
  }, [online, open]);

  const { orgs } = useSession();
  const roles = orgs.find((org) => org.id === orgId)?.roles ?? [];
  const mayScore = roles.some((role) => (RESULT_ROLES as readonly string[]).includes(role));
  const view = useMemo(
    () => viewOf(open, state, mayScore, online),
    [open, state, mayScore, online],
  );

  if (!view) return <NoMatch state={state} onRetry={() => void open.load()} />;
  return <MatchContext.Provider value={view}>{props.children}</MatchContext.Provider>;
}

function viewOf(
  open: OpenMatch,
  state: OpenMatchState,
  mayScore: boolean,
  online: boolean,
): MatchView | null {
  const { pack, def, match, mine } = state;
  if (!pack || !def || !match) return null;
  const waiting = mine.length;
  let trouble: SyncView['trouble'] = null;
  if (waiting > 0) {
    if (!online) trouble = 'offline';
    else if (state.unanswered >= MANY) trouble = 'unreachable';
    else trouble = state.blocked;
  }
  return {
    match,
    pack,
    def,
    closure: closureOf(match, mayScore),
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
      takenOverBy: waiting > 0 ? state.takenOverBy : null,
      takeOver: open.takeOver,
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
