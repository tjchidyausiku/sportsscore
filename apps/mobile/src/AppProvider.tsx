import type { ScoringStore } from '@ss/scoring';
import type { ApiClient, Me, OrgWithRoles } from '@ss/sdk';
import { useRouter, type Href } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { boot, type Booted } from './boot';
import type { Fan } from './fan/fan';
import { FanRuntime } from './fan/FanRuntime';
import { I18nProvider, phoneTranslator, type LanguageChoice } from './i18n';
import { openWaitingLinks } from './links';
import { PushRuntime, showNothingYet } from './push/PushRuntime';
import type { OpenMatches } from './scoring/openMatch';
import { SenderRuntime } from './scoring/SenderRuntime';
import type { ScoringSync } from './scoring/sync';
import { SignOutSheet } from './session/SignOutSheet';
import type { SessionState } from './session/session';
import { Banner, Empty, Screen } from './ui';

void SplashScreen.preventAutoHideAsync();

interface App extends Booted {
  signOut(): Promise<void>;
}
const Context = createContext<App | null>(null);

/** Opens what the phone remembers, then shows the app; or says why it cannot. */
export function AppProvider({ children }: { children: ReactNode }) {
  const [app, setApp] = useState<Booted | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(showNothingYet, []);
  useEffect(() => {
    let current = true;
    boot()
      .then(
        (booted) => current && setApp(booted),
        (err: unknown) =>
          current && setFailure(err instanceof Error ? err : new Error(String(err))),
      )
      .finally(() => void SplashScreen.hideAsync());
    return () => {
      current = false;
    };
  }, [attempt]);

  if (app) return <Running app={app}>{children}</Running>;
  if (!failure) return null;
  return (
    <BootFailure
      error={failure}
      onRetry={() => {
        setFailure(null);
        setAttempt(attempt + 1);
      }}
    />
  );
}

function BootFailure({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const t = phoneTranslator();
  const { top } = useSafeAreaInsets();
  return (
    <Screen top={top}>
      <Empty
        icon="alert-circle-outline"
        title={t('mobile.boot.failed')}
        text={t('mobile.boot.failedHelp')}
        action={{ label: t('mobile.tryAgain'), onPress: onRetry }}
      />
      <Banner tone="info" text={t('mobile.boot.details', { error: error.message })} />
    </Screen>
  );
}

function Running({ app, children }: { app: Booted; children: ReactNode }) {
  const { store, kv, session, scoring, sender, language } = app;
  /** The question at sign-out, while it is on screen. */
  const [asking, setAsking] = useState<{
    unsent: number;
    done: () => void;
    fail: (err: unknown) => void;
  } | null>(null);

  useEffect(() => {
    void session.refreshProfile();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') session.retrySaving();
    });
    return () => subscription.remove();
  }, [session]);

  const router = useRouter();
  useEffect(() => openWaitingLinks((path) => router.navigate(path as Href)), [router]);

  const leaving = useRef<Promise<void> | null>(null);
  const signOut = useCallback(() => {
    async function leave(): Promise<void> {
      // Nothing is sent behind the question: the answer may be to delete it.
      const release = sender.hold();
      try {
        const { user } = session.state();
        const unsent = user ? await store.unsentCount(user.id) : 0;
        if (unsent === 0) return await session.end();
        await new Promise<void>((done, fail) => setAsking({ unsent, done, fail }));
      } finally {
        release();
        leaving.current = null;
      }
    }
    // Two taps in the same moment are one question.
    return (leaving.current ??= leave());
  }, [session, sender, store]);

  const rememberLanguage = useCallback(
    (choice: LanguageChoice) => kv.set('language', choice),
    [kv],
  );
  const value = useMemo<App>(() => ({ ...app, signOut }), [app, signOut]);

  return (
    <I18nProvider initial={language} onChoice={rememberLanguage}>
      <Context.Provider value={value}>
        <FanRuntime fan={app.fan} />
        <SenderRuntime sender={sender} />
        {children}
        {/* After the pages, one of which it may open. */}
        <PushRuntime push={app.fan.push} />
        {asking && (
          <SignOutSheet
            unsent={asking.unsent}
            session={session}
            store={store}
            scoring={scoring}
            onClose={(failure) => {
              setAsking(null);
              if (failure === undefined) asking.done();
              else asking.fail(failure);
            }}
          />
        )}
      </Context.Provider>
    </I18nProvider>
  );
}

function useApp(): App {
  const app = useContext(Context);
  if (!app) throw new Error('This hook needs an AppProvider');
  return app;
}

export interface SessionView extends SessionState {
  user: Me | null;
  orgs: OrgWithRoles[];
  /** Rejects with an ApiError, whose message is an i18n key; else the phone could not save it. */
  signIn(email: string, password: string): Promise<void>;
  /**
   * Asks first when something is unsent. Resolves when that is settled, either way. Rejects
   * when the phone could not look, or could not delete everything.
   */
  signOut(): Promise<void>;
  /** Asks the server again who the user is and what they may do. Never rejects. */
  refreshProfile(): Promise<void>;
  /** Tries again after `unreadable`. Rejects when the phone's database fails. */
  restore(): Promise<void>;
  api: ApiClient;
}

export function useSession(): SessionView {
  const { session, signOut } = useApp();
  const state = useSyncExternalStore(session.subscribe, session.state);
  return useMemo(
    () => ({
      ...state,
      signIn: session.signIn,
      signOut,
      refreshProfile: session.refreshProfile,
      restore: session.restore,
      api: session.api,
    }),
    [state, session, signOut],
  );
}

export const useStore = (): ScoringStore => useApp().store;
export const useScoring = (): ScoringSync => useApp().scoring;
/** What needs no account: see `src/fan`. */
export const useFan = (): Fan => useApp().fan;
export const useKeyValue = () => useApp().kv;
/** For `MatchGate`; screens of a match use `useMatch`. */
export const useOpenMatches = (): OpenMatches => useApp().openMatches;
