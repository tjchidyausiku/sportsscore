import type { Locale } from '@ss/i18n';
import { ApiError, createDeviceClient, type DeviceClient } from '@ss/sdk';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { limitedFetch, noAnswer } from '@/api/http';

const KEY = 'device';
const OPTIONS: SecureStore.SecureStoreOptions = {
  // As for the session: readable while the phone is locked, never copied to another phone.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
const CREDENTIAL = /^[\w-]+\.[\w-]+$/;

const isUnknown = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 401 && err.message === 'devices.unauthorized';

/**
 * This phone as the server knows it for fans: `<deviceId>.<secret>`, without an account. The
 * only place that knows it. It is not the `deviceId` in app.db, which is the phone's id for
 * scoring.
 */
export interface FanDevice {
  /** Null before the phone registered. Rejects when SecureStore cannot be read now. */
  credential(): Promise<string | null>;
  /**
   * Does something as this phone, such as `(phone) => phone.setFollows(list)` or
   * `phone.update({ pushToken })`. Registers it first when that has not happened yet, and once
   * more when the server does not know it any longer. Rejects as the task does. What is still
   * running when the phone is removed does not register it again.
   */
  run<T>(task: (phone: DeviceClient) => Promise<T>): Promise<T>;
  /**
   * The server forgets this phone, with its follows and its push token. Resolves also when it
   * does not know it; rejects when it cannot be asked. The credential is kept: see `forget`.
   */
  remove(): Promise<void>;
  /** Deletes the credential. Rejects when SecureStore cannot, but it is not used any more. */
  forget(): Promise<void>;
  /** Tries again to save what SecureStore did not take. */
  retrySaving(): Promise<void>;
}

export interface FanDeviceOptions {
  baseUrl: string;
  /** The language of the app now, for what the server writes to the phone. */
  locale: () => Locale;
  /** The server has a new phone, with this language, which follows nothing yet. */
  onRegistered: (locale: Locale) => void;
}

export function createFanDevice({ baseUrl, locale, onRegistered }: FanDeviceOptions): FanDevice {
  /** Undefined until SecureStore was read. */
  let known: string | null | undefined;
  let saved = true;
  let reading: Promise<string | null> | null = null;
  let registering: Promise<string> | null = null;
  let last: Promise<void> = Promise.resolve();
  let removing = false;
  /** How often the phone was removed. */
  let removals = 0;

  const clientFor = (credential: string | null): DeviceClient =>
    createDeviceClient({
      baseUrl,
      fetch: limitedFetch(),
      deviceCredential: () => credential,
    });

  async function credential(): Promise<string | null> {
    if (known !== undefined) return known;
    reading ??= SecureStore.getItemAsync(KEY, OPTIONS)
      .then((text) => {
        known = text !== null && CREDENTIAL.test(text) ? text : null;
        return known;
      })
      .finally(() => (reading = null));
    return reading;
  }

  // One at a time, and always what is known now.
  function retrySaving(): Promise<void> {
    last = last.then(async () => {
      if (saved || known === undefined) return;
      const now = known;
      try {
        if (now === null) await SecureStore.deleteItemAsync(KEY, OPTIONS);
        else await SecureStore.setItemAsync(KEY, now, OPTIONS);
        if (known === now) saved = true;
      } catch {
        // Kept until the app ends; then the phone registers again.
      }
    });
    return last;
  }
  function remember(value: string | null): Promise<void> {
    known = value;
    saved = false;
    return retrySaving();
  }

  function register(): Promise<string> {
    registering ??= (async () => {
      const platform = Platform.OS === 'android' ? 'android' : 'ios';
      const told = locale();
      const answer = await clientFor(null).register({ platform, locale: told });
      const value = `${answer?.deviceId}.${answer?.secret}`;
      if (!answer?.deviceId || !answer.secret || !CREDENTIAL.test(value)) throw noAnswer();
      await remember(value);
      onRegistered(told);
      return value;
    })().finally(() => (registering = null));
    return registering;
  }

  return {
    credential,
    retrySaving,
    async remove() {
      // One that is being registered would be left at the server.
      await registering?.catch(() => {});
      const now = await credential();
      if (now === null) return;
      removing = true;
      try {
        await clientFor(now)
          .remove()
          .catch((err: unknown) => {
            if (!isUnknown(err)) throw err;
          });
        removals += 1;
      } finally {
        removing = false;
      }
    },
    async forget() {
      await remember(null);
      if (!saved) throw new Error('The phone could not delete its credential');
    },
    async run(task) {
      const before = removals;
      const now = (await credential()) ?? (await register());
      try {
        return await task(clientFor(now));
      } catch (err) {
        if (!isUnknown(err) || removing || removals !== before) throw err;
        // Unless another task has done so meanwhile.
        if (known === now) await remember(null);
        return task(clientFor(known ?? (await register())));
      }
    },
  };
}
