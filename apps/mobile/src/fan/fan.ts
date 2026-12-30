import type { Locale } from '@ss/i18n';
import type { SqlDb } from '@ss/scoring';
import { createPublicClient, type PublicDirectoryQuery, type PublicFixture } from '@ss/sdk';
import { limitedFetch } from '@/api/http';
import type { KeyValue } from '@/db/key-value';
import { openFanCache } from './cache';
import { createFanData, type FanData, type How } from './data';
import { createFanDevice, type FanDevice } from './device';
import { openFollows, type FollowStore } from './follows';
import { keys, MANY } from './keys';
import { createLiveHub, type LiveHub } from './live';
import { cameToFront, wentToBack } from './steady';

/** Of one site so many matches are fetched one by one, more of them as a list. */
const SINGLE = 3;

export type SiteApi = ReturnType<ReturnType<typeof createPublicClient>['site']>;

/**
 * - `front`: the app is on screen again.
 * - `network`: the phone has another connection, or one again.
 * - `server`: the live connection works. All phones hear that at once when a server returns.
 */
export type Wake = 'front' | 'network' | 'server';

/** The half of the app that needs no account. */
export interface Fan {
  device: FanDevice;
  follows: FollowStore;
  data: FanData;
  live: LiveHub;
  /** The public API of an organisation, without a session. */
  site(slug: string): SiteApi;
  directory: ReturnType<typeof createPublicClient>['directory'];
  /** The app is on screen for the first time. */
  start(locale: Locale): void;
  setLocale(locale: Locale): void;
  back(): void;
  front(): void;
  /** The phone has another network, or one again. */
  connected(): void;
  /** Tells a page that it may be worth asking again. */
  onWake(listener: (why: Wake) => void): () => void;
  inFront(): boolean;
}

export interface FanOptions {
  /** app.db */
  db: SqlDb;
  kv: KeyValue;
  baseUrl: string;
}

export async function openFan({ db, kv, baseUrl }: FanOptions): Promise<Fan> {
  let locale: Locale = 'en';
  let isBack = false;
  const wakes = new Set<(why: Wake) => void>();
  const wake = (why: Wake): void => {
    for (const listener of [...wakes]) listener(why);
  };

  const device = createFanDevice({
    baseUrl,
    locale: () => locale,
    onRegistered: () => follows.resend(),
  });
  const follows = await openFollows(kv, device);
  const followed = (): ReadonlySet<string> => new Set(follows.state().follows.map((f) => f.slug));
  const data = createFanData({
    cache: await openFanCache(db, followed),
    onGone: follows.siteGone,
    onSeen: follows.siteSeen,
  });
  const api = createPublicClient({
    baseUrl,
    fetch: limitedFetch(),
    // The answers may be kept for 30 seconds, and iOS does. Too old for a match in play.
    headers: { 'cache-control': 'no-cache' },
    deviceCredential: device.credential,
  });

  const loadMatch = (slug: string, id: string, how: How): Promise<void> =>
    data.load(keys.match(slug, id), () => api.site(slug).fixture(id), how);

  async function fetchLive(slug: string, ids: string[]): Promise<void> {
    if (ids.length <= SINGLE) {
      await Promise.all(ids.map((id) => loadMatch(slug, id, 'poll')));
      return;
    }
    const key = keys.many(slug, 'upcoming');
    const query = { ...MANY, view: 'upcoming' } as const;
    await data.load(key, () => api.site(slug).fixtures(query), 'poll');
    const { data: page, failure } = data.entry<{ items: PublicFixture[] }>(key);
    if (failure !== null || !page) return;
    // Over by now, or too far down the list.
    const others = ids.filter((id) => !page.items.some((item) => item.id === id));
    await Promise.all(others.slice(0, SINGLE).map((id) => loadMatch(slug, id, 'poll')));
  }

  const live = createLiveHub({
    baseUrl,
    deviceCredential: device.credential,
    onMatch: data.message,
    onOnline: () => wake('server'),
    fetch: fetchLive,
  });

  return {
    device,
    follows,
    data,
    live,
    site: api.site,
    directory: (query?: PublicDirectoryQuery) => api.directory(query),
    start(first) {
      locale = first;
      follows.start();
    },
    setLocale(next) {
      locale = next;
    },
    back() {
      if (isBack) return;
      isBack = true;
      wentToBack();
      live.toBack();
      // The phone may end the app without a word.
      data.flush();
    },
    front() {
      if (!isBack) return;
      isBack = false;
      cameToFront();
      live.toFront();
      void device.retrySaving();
      follows.retry();
      wake('front');
    },
    connected() {
      live.renew();
      follows.retry();
      wake('network');
    },
    inFront: () => !isBack,
    onWake(listener) {
      wakes.add(listener);
      return () => wakes.delete(listener);
    },
  };
}
