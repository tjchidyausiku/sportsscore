import type { ExpoConfig } from 'expo/config';
import { version } from './package.json';

const LOCAL_API = 'http://localhost:4000';
const LOCAL_WEB = 'http://localhost:3000';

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

/** The website, where accounts are made. Without it a production build only says so. */
function webUrl(): string | null {
  const url = process.env.EXPO_PUBLIC_WEB_URL?.trim().replace(/\/+$/, '');
  if (process.env.APP_ENV !== 'production') return url || LOCAL_WEB;
  if (!url) return null;
  if (!/^https:\/\//i.test(url)) {
    throw new Error('EXPO_PUBLIC_WEB_URL must be an https:// address in a production build');
  }
  return url;
}

/**
 * Our project at Expo, for notifications. Without it the app is built all the same, and says
 * that it cannot be notified.
 */
function projectId(): string | null {
  const id = process.env.EXPO_PROJECT_ID?.trim();
  if (!id) return null;
  if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    throw new Error('EXPO_PROJECT_ID must be the id of the Expo project, not its name');
  }
  return id;
}

/** For the end-to-end tests: an Android build that may use http://, with localhost only. */
function allowsLocalhostHttp(): boolean {
  if (process.env.ALLOW_LOCALHOST_HTTP !== '1') return false;
  if (process.env.APP_ENV === 'production') {
    throw new Error('ALLOW_LOCALHOST_HTTP is for test builds, never for a production build');
  }
  return true;
}

export default (): ExpoConfig => {
  const project = projectId();
  const web = webUrl();
  const services = process.env.GOOGLE_SERVICES_FILE?.trim();
  return {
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
      // Unlike Android below, iOS puts the databases in the phone's backups, with the squads of
      // the saved matches: neither Expo nor expo-sqlite has a setting against it. A phone that
      // gets such a backup makes itself a new id for scoring and deletes the saved matches (see
      // src/scoring/phoneId.ts), but the names are in the backup itself. To be decided before
      // the first release: docs/local-setup.md, "Before the app goes live".
    },
    android: {
      // Firebase brings the notifications to Android.
      ...(services && { googleServicesFile: services }),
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
      [
        'expo-notifications',
        {
          color: '#047857',
          // The one in src/push/channel.ts, which cannot be imported here.
          defaultChannel: 'expo_notifications_fallback_notification_channel',
          mode: process.env.APP_ENV === 'production' ? 'production' : 'development',
          // Without a paid Apple account an iPhone build that has this cannot be signed.
          enableRemoteNotifications: project !== null,
        },
      ],
      ...(allowsLocalhostHttp() ? ['./plugins/with-localhost-http'] : []),
    ],
    extra: {
      apiUrl: apiUrl(),
      ...(web && { webUrl: web }),
      ...(project && { eas: { projectId: project } }),
    },
  };
};
