import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider } from '@/AppProvider';
import { useI18n } from '@/i18n';
import { ShareStage } from '@/scoring/share';
import { usePalette } from '@/theme';

/** A link into the app still has the tabs behind it. */
export const unstable_settings = { anchor: '(tabs)' };

export default function RootLayout() {
  const c = usePalette();
  const base = useColorScheme() === 'dark' ? DarkTheme : DefaultTheme;
  const colors = {
    ...base.colors,
    primary: c.link,
    background: c.background,
    card: c.background,
    text: c.text,
    border: c.line,
  };
  return (
    <SafeAreaProvider>
      <ThemeProvider value={{ ...base, colors }}>
        <StatusBar style="auto" />
        <AppProvider>
          <Screens />
          <ShareStage />
        </AppProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function Screens() {
  const { t } = useI18n();
  // From iOS 26 a title bar without a background lies over its page, and the page would have to
  // make room itself. One that is not transparent takes its own space, as on Android.
  return (
    <Stack screenOptions={{ headerBackTitle: t('mobile.back'), headerTransparent: false }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="org/[slug]" options={{ title: t('mobile.org.title') }} />
      <Stack.Screen name="team/[slug]/[teamId]" options={{ title: t('mobile.team.title') }} />
      <Stack.Screen name="match/[slug]/[fixtureId]" options={{ title: t('mobile.match.title') }} />
      <Stack.Screen name="news/[slug]/[postSlug]" options={{ title: t('mobile.news.title') }} />
      <Stack.Screen name="+not-found" options={{ title: t('mobile.missing.title') }} />
      <Stack.Screen name="sign-in" options={{ title: t('auth.login') }} />
      <Stack.Screen name="join/index" options={{ title: t('mobile.join.title') }} />
      <Stack.Screen name="join/[code]" options={{ title: t('mobile.join.title') }} />
      <Stack.Screen
        name="scoring/[orgId]/[fixtureId]/index"
        options={{ title: t('mobile.match.title') }}
      />
      <Stack.Screen
        name="scoring/[orgId]/[fixtureId]/lineups"
        options={{ title: t('mobile.match.lineups') }}
      />
      <Stack.Screen
        name="scoring/[orgId]/[fixtureId]/live"
        options={{ title: t('mobile.live.title') }}
      />
      <Stack.Screen
        name="scoring/[orgId]/[fixtureId]/report"
        options={{ title: t('mobile.report.title') }}
      />
      <Stack.Screen
        name="scoring/[orgId]/[fixtureId]/sign-off"
        options={{ title: t('mobile.signOff.title') }}
      />
    </Stack>
  );
}
