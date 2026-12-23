import type { ExpoConfig } from 'expo/config';
import { version } from './package.json';

const LOCAL_API = 'http://localhost:4000';

/**
 * The API the app talks to. It is fixed when the app is built, and a phone in someone's hand
 * can only reach a public address, so a production build refuses to guess.
 */
function apiUrl(): string {
  const url = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (process.env.APP_ENV !== 'production') return url || LOCAL_API;
  if (!url) throw new Error('EXPO_PUBLIC_API_URL must be set for a production build');
  if (!/^https:\/\//i.test(url)) {
    throw new Error('EXPO_PUBLIC_API_URL must be an https:// address in a production build');
  }
  return url;
}

export default (): ExpoConfig => ({
  name: 'SportsScore',
  slug: 'sportsscore',
  version,
  scheme: 'sportsscore',
  platforms: ['ios', 'android'],
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  ios: {
    // Cannot change after the first upload to the store; nor can the Android package.
    bundleIdentifier: 'app.sportsscore.mobile',
    supportsTablet: true,
    config: { usesNonExemptEncryption: false },
  },
  android: {
    package: 'app.sportsscore.mobile',
    // Squads hold children's names, and a copy of the database on another phone would score
    // under this phone's id.
    allowBackup: false,
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#047857' },
  },
  plugins: [
    'expo-router',
    'expo-localization',
    'expo-sqlite',
    ['expo-secure-store', { configureAndroidBackup: false, faceIDPermission: false }],
    [
      'expo-splash-screen',
      { image: './assets/splash.png', imageWidth: 120, backgroundColor: '#047857' },
    ],
  ],
  extra: { apiUrl: apiUrl() },
});
