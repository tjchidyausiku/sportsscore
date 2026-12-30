import { createTranslator, type Locale } from '@ss/i18n';
import type { DeviceClient } from '@ss/sdk';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { KeyValue } from '@/db/key-value';
import type { FanDevice } from '@/fan/device';
import { CHANNEL } from './channel';

/** iOS answers a request for a token only once it has a connection. */
const TOKEN_MS = 20_000;
/** Between tries that nothing else sets off; doubled each time, and never quite the same. */
const WAIT_MS = 60_000;
const MAX_WAIT_MS = 60 * 60_000;
/** So many taps are remembered, to know one that the phone reports again. */
const REMEMBERED = 20;
/** The server may have a token of this phone, or not. */
const UNSURE = 'unsure';

export interface PushState {
  /** This build of the app can receive notifications. */
  available: boolean;
  /** What the user chose; null before they were asked. */
  wanted: boolean | null;
  /** What the phone says; null before it was asked. `denied`: it will not ask the user again. */
  permission: 'granted' | 'denied' | 'undetermined' | null;
  /**
   * Why no notification can arrive although they are wanted and allowed: `waiting` for a
   * connection or an answer, or `unavailable`, since the build lacks something. Both are tried
   * again.
   */
  trouble: 'waiting' | 'unavailable' | null;
  /** They are turned off, but the server could not be told yet. */
  leaving: boolean;
}

/** As it is saved. */
interface Saved {
  wanted: boolean | null;
  /** A digest of the token that the server took last, `UNSURE`, or null when it has none. */
  taken: string | null;
  /** The phone's id at the server and the language that it was told. */
  locale: string | null;
  /** The notifications that were tapped last. */
  opened: string[];
}
const NOTHING: Saved = { wanted: null, taken: null, locale: null, opened: [] };

export interface Push {
  subscribe(listener: () => void): () => void;
  state(): PushState;
  /**
   * Turns notifications on, and asks the phone for permission if it has not been asked. `on`
   * also when the server hears of it only later. Rejects when the phone cannot save it, or does
   * not answer. `onAnswered` is called once the phone has its answer: the token can take long.
   */
  enablePush(onAnswered?: () => void): Promise<'on' | 'denied' | 'unavailable'>;
  /** Turns them off here at once, and at the server now or later. Rejects as `enablePush`. */
  disablePush(): Promise<void>;
  /** The app is on screen for the first time. Returns what to do when it is taken down. */
  start(): () => void;
  /** Nothing is tried again by itself while the app is not in front. */
  toBack(): void;
  toFront(): void;
  /** Something changed that may let through what could not be done, or that the user changed. */
  sync(): Promise<void>;
  /** The server has a new phone, with this language and without a token. */
  registered(locale: Locale): void;
  /** True the first time that the user taps this notification. */
  isNew(notification: string): boolean;
  /** Writes down again what is known here. Rejects as `enablePush`. */
  save(): Promise<void>;
  /** Forgets everything but which notifications were opened. Rejects as `enablePush`. */
  clear(): Promise<void>;
}

export interface PushOptions {
  kv: KeyValue;
  device: FanDevice;
  /** Our project at Expo, or null for a build that has none. */
  projectId: string | null;
  /** The language of the app now. */
  locale: () => Locale;
}

/** What is left of a damaged one is not trusted. */
function isSaved(value: unknown): value is Saved {
  const { wanted, taken, locale, opened } = (value ?? {}) as Record<keyof Saved, unknown>;
  const isText = (item: unknown): boolean => typeof item === 'string';
  return (
    (wanted === null || typeof wanted === 'boolean') &&
    (taken === null || isText(taken)) &&
    (locale === null || isText(locale)) &&
    Array.isArray(opened) &&
    opened.every(isText)
  );
}

/** What a build without its credentials answers. Anything else may pass. */
const isLacking = (err: unknown): boolean =>
  /FirebaseApp|googleServicesFile|aps-environment/i.test(err instanceof Error ? err.message : '');

async function within<T>(ms: number, task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The phone gave no token in time')), ms);
  });
  try {
    return await Promise.race([task, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether this phone is notified. The user's choice is saved here first; the server is told
 * after, as often as it takes. The token itself is a secret and is not saved.
 */
export async function openPush({ kv, device, projectId, locale }: PushOptions): Promise<Push> {
  const found = await kv.get<unknown>('push');
  let saved: Saved = isSaved(found) ? found : NOTHING;
  let permission: PushState['permission'] = null;
  let trouble: PushState['trouble'] = null;
  /** The last try to remove the token failed. */
  let stuck = false;
  /** Expo's token, once it is known in this run of the app, and the phone's that it is for. */
  let token: string | null = null;
  let native: string | null = null;
  let asking = false;
  /** The phone has given its token back, since the server could not be told. */
  let quiet = false;
  let front = true;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<unknown> = Promise.resolve();
  let running: Promise<void> | null = null;
  /** Counts how often all was forgotten: what began before that saves nothing any more. */
  let life = 0;
  let again = false;
  const listeners = new Set<() => void>();

  const view = (): PushState => ({
    available: projectId !== null,
    wanted: saved.wanted,
    permission,
    trouble: saved.wanted ? trouble : null,
    leaving: saved.wanted !== true && saved.taken !== null && stuck,
  });
  let state = view();
  function tell(): void {
    state = view();
    for (const listener of [...listeners]) listener();
  }

  /** One after the other. Changes nothing when the phone cannot save it. */
  function save(over: Partial<Saved>): Promise<void> {
    const own = life;
    const result = saving.then(async () => {
      if (own !== life) return;
      const next = { ...saved, ...over };
      await kv.set('push', next);
      saved = next;
      tell();
    });
    saving = result.catch(() => {});
    return result;
  }

  async function readPermission(): Promise<void> {
    if (projectId === null) return;
    const now = await Notifications.getPermissionsAsync();
    // Android says `denied` also before it was ever asked.
    const refused = now.status === 'denied' && !now.canAskAgain;
    permission = now.granted ? 'granted' : refused ? 'denied' : 'undetermined';
    tell();
  }

  /** Android shows its own question only for an app that has a channel. */
  async function nameChannel(): Promise<void> {
    if (Platform.OS !== 'android') return;
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: createTranslator(locale())('mobile.push.channel'),
      importance: Notifications.AndroidImportance.HIGH,
    });
  }

  /** The phone's id at the server, without its secret; null before it registered. */
  const deviceId = async (): Promise<string | null> =>
    (await device.credential())?.split('.')[0] ?? null;
  /** Tells whether the server has this token of this registration. */
  const digest = async (value: string): Promise<string> =>
    digestStringAsync(CryptoDigestAlgorithm.SHA256, `${await deviceId()} ${value}`);

  /** Else the library goes on telling Expo about every new token of this phone. */
  const stopTelling = (): Promise<unknown> =>
    Notifications.setAutoServerRegistrationEnabledAsync(false).catch(() => {});

  async function askToken(project: string): Promise<string> {
    asking = true;
    quiet = false;
    try {
      const given = Notifications.getExpoPushTokenAsync({ projectId: project }).then(
        async (answer) => {
          // The library has just begun with it, maybe long after nobody wants it any more.
          if (saved.wanted !== true) await stopTelling();
          return answer;
        },
      );
      return (await within(TOKEN_MS, given)).data;
    } finally {
      asking = false;
    }
  }

  /**
   * What one try may do. When all is forgotten meanwhile, it saves nothing more and does not
   * reach the server, where it would register this phone again.
   */
  function begin() {
    const own = life;
    const check = (): void => {
      if (own !== life) throw new Error('All was forgotten meanwhile');
    };
    return {
      async save(over: Partial<Saved>): Promise<void> {
        check();
        await save(over);
      },
      /** Nothing may be waited for between the check and `run`, which notes a removal itself. */
      async run(task: (phone: DeviceClient) => Promise<void>): Promise<void> {
        check();
        await device.run(task);
      },
    };
  }
  type Try = ReturnType<typeof begin>;

  async function sendLocale(own: Try): Promise<void> {
    const id = await deviceId();
    if (id === null) return;
    const now = locale();
    if (saved.locale === `${id} ${now}`) return;
    // Before it is sent: if the answer is lost, the server may have it.
    if (saved.locale !== null) await own.save({ locale: null });
    await own.run((phone) => phone.update({ locale: now }));
    const told = `${await deviceId()} ${now}`;
    await own.save({ locale: told });
  }

  async function removeToken(own: Try): Promise<void> {
    if (saved.taken === null) return;
    // A phone that is not registered has nothing there.
    if ((await device.credential()) !== null) {
      // Before it is sent: if the answer is lost, the server may have none any more.
      if (saved.taken !== UNSURE) await own.save({ taken: UNSURE });
      await own.run((phone) => phone.update({ pushToken: null }));
    }
    await own.save({ taken: null });
  }

  async function sendToken(project: string, own: Try): Promise<void> {
    if (permission !== 'granted') {
      // Expo may drop the token of a phone that shows nothing.
      if (saved.taken !== null && saved.taken !== UNSURE) await own.save({ taken: UNSURE });
      return;
    }
    await nameChannel();
    token ??= await askToken(project);
    const now = token;
    if (saved.taken === (await digest(now))) return;
    // Before it is sent: if the answer is lost, the server may have it.
    if (saved.taken !== UNSURE) await own.save({ taken: UNSURE });
    if (saved.wanted !== true) return;
    await own.run((phone) => phone.update({ pushToken: now }));
    const taken = await digest(now);
    await own.save({ taken });
  }

  /** The server still sends messages, but the phone takes none. */
  async function quieten(): Promise<void> {
    if (quiet || projectId === null) return;
    // It is another one the next time.
    token = null;
    native = null;
    await within(TOKEN_MS, Notifications.unregisterForNotificationsAsync());
    quiet = true;
  }

  /** Tries again by itself, unless something else does sooner. */
  function plan(): void {
    clearTimeout(timer);
    if (!front) return;
    const wait = Math.min(WAIT_MS * 2 ** failures, MAX_WAIT_MS) * (0.75 + Math.random() / 2);
    failures += 1;
    timer = setTimeout(() => void sync(), wait);
  }

  /** Brings the server to what is wanted here. */
  async function once(): Promise<void> {
    const began = life;
    const own = begin();
    clearTimeout(timer);
    await readPermission().catch(() => {});
    const told = await sendLocale(own).then(
      () => true,
      () => false,
    );
    if (saved.wanted !== true) {
      stuck = await removeToken(own).then(
        () => false,
        () => true,
      );
      if (stuck && began === life) {
        tell();
        await quieten().catch(() => {});
      }
    } else if (projectId !== null) {
      trouble = await sendToken(projectId, own).then(
        () => null,
        (err: unknown) => (isLacking(err) ? 'unavailable' : 'waiting'),
      );
    }
    tell();
    if (began !== life) return;
    // Only another build cures `unavailable`.
    if (told && !(saved.wanted === true ? trouble === 'waiting' : stuck)) failures = 0;
    else plan();
  }

  /** One at a time. What changes meanwhile is looked at after. */
  function sync(): Promise<void> {
    again = true;
    running ??= (async () => {
      while (again) {
        again = false;
        await once();
      }
    })().finally(() => (running = null));
    return running;
  }

  function onToken({ data }: Notifications.DevicePushToken): void {
    const other = typeof data === 'string' ? data : JSON.stringify(data);
    if (other === native) return;
    native = other;
    // The phone also tells it whenever it is asked for one.
    if (asking) return;
    token = null;
    if (saved.wanted) void sync();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    async enablePush(onAnswered) {
      if (projectId === null) return 'unavailable';
      await save({ wanted: true });
      await nameChannel().catch(() => {});
      const now = await Notifications.getPermissionsAsync();
      if (!now.granted && now.canAskAgain) await Notifications.requestPermissionsAsync();
      await readPermission();
      onAnswered?.();
      failures = 0;
      await sync();
      if (permission !== 'granted') return 'denied';
      return trouble === 'unavailable' ? 'unavailable' : 'on';
    },
    async disablePush() {
      await save({ wanted: false });
      failures = 0;
      await stopTelling();
      void sync();
    },
    start() {
      front = true;
      void (async () => {
        // iOS keeps the credential of an app that was deleted, and the server its token.
        if (found === null && (await device.credential()) !== null && saved.taken === null) {
          await save({ taken: UNSURE });
        }
      })()
        .catch(() => {})
        .then(sync);
      const subscription = Notifications.addPushTokenListener(onToken);
      return () => {
        subscription.remove();
        front = false;
        clearTimeout(timer);
      };
    },
    toBack() {
      front = false;
      clearTimeout(timer);
    },
    toFront() {
      front = true;
      void sync();
    },
    save: () => save({}),
    sync,
    registered(told) {
      void deviceId()
        .then((id) => save({ locale: `${id} ${told}` }))
        .catch(() => {})
        .then(sync);
    },
    isNew(notification) {
      if (saved.opened.includes(notification)) return false;
      const opened = [...saved.opened, notification].slice(-REMEMBERED);
      // Counts at once, as the same one can come twice in a row.
      saved = { ...saved, opened };
      void save({ opened }).catch(() => {});
      return true;
    },
    async clear() {
      const had = saved.wanted !== null;
      life += 1;
      token = null;
      trouble = null;
      stuck = false;
      failures = 0;
      clearTimeout(timer);
      saved = { ...NOTHING, opened: saved.opened };
      tell();
      // Before anything else is waited for, so that it is in its turn.
      const written = save(saved);
      if (had && projectId !== null) {
        await stopTelling();
        void Notifications.unregisterForNotificationsAsync().catch(() => {});
      }
      await written;
    },
  };
}
