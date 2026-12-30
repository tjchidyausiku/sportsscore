import '@testing-library/react-native/matchers';
import { AppState } from 'react-native';
import { appState, fakeFetch, resetFakes } from './fakes';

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
    deleteItemAsync: async (key: string) => void secure.items.delete(key),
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

jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID(),
}));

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
  globalThis.fetch = fakeFetch as typeof fetch;
});
