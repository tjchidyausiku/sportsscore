import '@testing-library/react-native/matchers';
import { AppState, Linking } from 'react-native';
import { appState, fakeFetch, pushes, resetFakes } from './fakes';

jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: async (name: string) =>
    jest.requireActual<typeof import('./fakes')>('./fakes').disk.open(name),
}));

jest.mock('expo-secure-store', () => {
  const { secure } = jest.requireActual<typeof import('./fakes')>('./fakes');
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
    getItemAsync: async (key: string) => {
      await secure.busyReads;
      if (secure.failReads) throw new Error('The keychain is not available');
      return secure.items.get(key) ?? null;
    },
    setItemAsync: async (key: string, value: string) => {
      await secure.busy;
      if (secure.failWrites) throw new Error('The keychain is not available');
      secure.items.set(key, value);
    },
    async deleteItemAsync(key: string) {
      if (secure.failWrites) throw new Error('The keychain is not available');
      secure.items.delete(key);
    },
  };
});

jest.mock('expo-network', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  const { network } = jest.requireActual<typeof import('./fakes')>('./fakes');
  const watch = (tell: () => void) => {
    network.watchers.add(tell);
    return () => network.watchers.delete(tell);
  };
  return { useNetworkState: () => useSyncExternalStore(watch, () => network.state) };
});

jest.mock('@ss/sdk/live', () => ({
  createLiveClient: jest.requireActual<typeof import('./fakes')>('./fakes').fakeLiveClient,
  MAX_WATCHED_MATCHES: 50,
}));

jest.mock('expo-keep-awake', () => ({ useKeepAwake: jest.fn() }));

jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: { Light: 'light' },
  impactAsync: jest.fn(async () => {}),
}));

jest.mock('react-native-view-shot', () => {
  const { camera } = jest.requireActual<typeof import('./fakes')>('./fakes');
  return {
    async captureRef(_: unknown, options: (typeof camera.asked)[number]) {
      camera.asked.push(options);
      await camera.busy;
      if (camera.fail) throw new Error('No picture');
      const uri = `/tmp/ReactNative/${camera.asked.length}.png`;
      camera.files.add(uri);
      return uri;
    },
    releaseCapture: (uri: string) => void camera.files.delete(uri),
  };
});

jest.mock('expo-sharing', () => {
  const { camera, shareSheet } = jest.requireActual<typeof import('./fakes')>('./fakes');
  return {
    isAvailableAsync: async () => shareSheet.available,
    async shareAsync(uri: string) {
      const exists = camera.files.has(uri.replace('file://', ''));
      shareSheet.shared.push({ uri, exists });
      await shareSheet.open;
      if (shareSheet.fail) throw new Error('No share sheet');
    },
  };
});

// Nothing of the real one is loaded: it could ask Expo's server for a token.
jest.mock('expo-notifications', () => {
  const { pushes } = jest.requireActual<typeof import('./fakes')>('./fakes');
  const permission = () => ({
    ...pushes.permission,
    granted: pushes.permission.status === 'granted',
    expires: 'never',
  });
  const listen = <T>(all: Set<T>, listener: T) => {
    all.add(listener);
    return { remove: () => all.delete(listener) };
  };
  return {
    DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
    AndroidImportance: { HIGH: 6 },
    getPermissionsAsync: async () => permission(),
    async requestPermissionsAsync() {
      if (pushes.failPermission) {
        await pushes.question;
        throw new Error('The phone gave no answer');
      }
      if (pushes.permission.status !== 'granted' && pushes.permission.canAskAgain) {
        pushes.questions += 1;
        pushes.log.push('question');
        await pushes.question;
        // Android says `denied` from the start, and asks a second time after the first no.
        const android = pushes.permission.status === 'denied';
        const canAskAgain = android && pushes.says === 'denied' && pushes.questions < 2;
        pushes.permission = { status: pushes.says, canAskAgain };
      }
      return permission();
    },
    async getExpoPushTokenAsync({ projectId }: { projectId?: string } = {}) {
      pushes.tokenRequests.push(projectId);
      await pushes.busy;
      if (pushes.noToken) throw pushes.noToken;
      // The phone tells its listeners too, each time.
      pushes.changeToken(pushes.native);
      pushes.auto = true;
      return { type: 'expo', data: `ExponentPushToken[${pushes.native}]` };
    },
    getDevicePushTokenAsync: async () => ({ type: 'ios', data: pushes.native }),
    setAutoServerRegistrationEnabledAsync: async (on: boolean) => void (pushes.auto = on),
    unregisterForNotificationsAsync: async () => void pushes.log.push('unregister'),
    addPushTokenListener: (listener: never) => listen(pushes.tokenListeners, listener),
    addNotificationResponseReceivedListener: (listener: never) =>
      listen(pushes.responses, listener),
    getLastNotificationResponse: () => pushes.last,
    clearLastNotificationResponse: () => void (pushes.last = null),
    setNotificationHandler: (handler: never) => void (pushes.handler = handler),
    async setNotificationChannelAsync(id: string, channel: { name: string }) {
      pushes.log.push('channel');
      pushes.channels.set(id, channel);
    },
  };
});

jest.mock('expo-crypto', () => {
  const { createHash, randomUUID } =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digestStringAsync: async (_: string, text: string) =>
      createHash('sha256').update(text).digest('hex'),
    randomUUID: () => randomUUID(),
  };
});

jest.mock('expo-localization', () => {
  const locales = () =>
    jest
      .requireActual<typeof import('./fakes')>('./fakes')
      .phone.languages.map((languageCode) => ({ languageCode }));
  return { getLocales: locales, useLocales: locales };
});

// What a build of the app would carry: the real configuration.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: jest.requireActual<typeof import('../app.config')>('../app.config').default(),
  },
}));

beforeEach(() => {
  resetFakes();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') appState.listeners.add(listener as never);
    return { remove: () => appState.listeners.delete(listener as never) } as never;
  });
  jest.spyOn(Linking, 'openSettings').mockImplementation(async () => {
    pushes.settingsOpened += 1;
  });
  globalThis.fetch = fakeFetch as typeof fetch;
});
