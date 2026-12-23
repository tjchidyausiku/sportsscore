import { Tabs } from 'expo-router/js-tabs';
import { useI18n } from '@/i18n';
import { usePalette } from '@/theme';
import { Icon, type IconName } from '@/ui';

const TABS: { name: string; label: string; icon: IconName; chosen: IconName }[] = [
  { name: 'index', label: 'mobile.tabs.home', icon: 'home-outline', chosen: 'home' },
  { name: 'find', label: 'mobile.tabs.find', icon: 'search-outline', chosen: 'search' },
  { name: 'score', label: 'mobile.tabs.score', icon: 'stopwatch-outline', chosen: 'stopwatch' },
  { name: 'settings', label: 'mobile.tabs.settings', icon: 'settings-outline', chosen: 'settings' },
];

export default function TabsLayout() {
  const { t } = useI18n();
  const c = usePalette();
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: c.link,
        tabBarInactiveTintColor: c.muted,
        tabBarLabelStyle: { fontSize: 13, fontWeight: '600' },
        headerTitleStyle: { fontSize: 24, fontWeight: '700' },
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
