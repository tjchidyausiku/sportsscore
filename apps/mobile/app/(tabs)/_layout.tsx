import { Tabs } from 'expo-router/js-tabs';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '@/i18n';
import { usePalette } from '@/theme';
import { Icon, type IconName } from '@/ui';

const TABS: { name: string; label: string; icon: IconName; chosen: IconName }[] = [
  { name: 'index', label: 'mobile.tabs.home', icon: 'home-outline', chosen: 'home' },
  { name: 'find', label: 'mobile.tabs.find', icon: 'search-outline', chosen: 'search' },
  { name: 'score', label: 'mobile.tabs.score', icon: 'stopwatch-outline', chosen: 'stopwatch' },
  { name: 'settings', label: 'mobile.tabs.settings', icon: 'settings-outline', chosen: 'settings' },
];

const TITLE = 24;
const MAX_TITLE_SCALE = 1.3;
const LABEL = 13;
/** Beyond this the four labels no longer fit beside each other. */
const MAX_SCALE = 1.6;
/** Of the navigator's own bar, which does not grow with the text. */
const BAR = 49;

export default function TabsLayout() {
  const { t } = useI18n();
  const c = usePalette();
  const { fontScale, width, height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const label = LABEL * Math.min(Math.max(fontScale, 1), MAX_SCALE);
  // iOS makes the title bar 44 high, and 32 in landscape.
  const title = TITLE * Math.min(Math.max(fontScale, 1), width > height ? 1 : MAX_TITLE_SCALE);
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: c.link,
        tabBarInactiveTintColor: c.muted,
        // Scaled here, because the bar has to grow by as much.
        tabBarAllowFontScaling: false,
        tabBarLabelStyle: { fontSize: label, fontWeight: '600' },
        tabBarStyle: { height: BAR + Math.ceil((label - LABEL) * 1.4) + bottom },
        headerTitleAllowFontScaling: false,
        headerTitleStyle: { fontSize: title, fontWeight: '700' },
        headerTitleAlign: 'left',
      }}
    >
      {TABS.map(({ name, label, icon, chosen }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title: t(label),
            // The chosen one is filled in too, not only coloured.
            tabBarIcon: ({ color, focused, size }) => (
              <Icon name={focused ? chosen : icon} color={String(color)} size={size} />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}
