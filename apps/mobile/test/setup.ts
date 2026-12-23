import '@testing-library/react-native/matchers';
import { fakeFetch, resetFakes } from './fakes';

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

jest.mock('expo-network', () => ({
  useNetworkState: () => jest.requireActual<typeof import('./fakes')>('./fakes').network.state,
}));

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
  globalThis.fetch = fakeFetch as typeof fetch;
});
