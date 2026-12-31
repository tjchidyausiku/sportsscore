import type { Locale } from '@ss/i18n';
import type { SqlDb } from '@ss/scoring';
import { createPublicClient, type PublicDirectoryQuery, type PublicFixture } from '@ss/sdk';
import { limitedFetch } from '@/api/http';
import type { KeyValue } from '@/db/key-value';
import { openPush, type Push } from '@/push/register';
import { openFanCache } from './cache';
import { createFanData, type FanData, type How } from './data';
import { createFanDevice, type FanDevice } from './device';
import { openFollows, type FollowStore } from './follows';
import { keys, MANY, type ListView } from './keys';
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
  push: Push;
  /** The public API of an organisation, without a session. */
  site(slug: string): SiteApi;
  directory: ReturnType<typeof createPublicClient>['directory'];
  /** The app is on screen for the first time. Returns what to do when it is taken down. */
  start(locale: Locale): () => void;
  setLocale(locale: Locale): void;
  back(): void;
  front(): void;
  /** The phone has another network, or one again. */
  connected(): void;
  /** Tells a page that it may be worth asking again. */
  onWake(listener: (why: Wake) => void): () => void;
  inFront(): boolean;
  /**
   * Deletes what the app and the server have about this fan: follows, notifications, saved pages
   * and the phone's registration. Nothing of scoring, nor the session. The server comes first,
   * so without it nothing is deleted: rejects with an ApiError. `partly` when the phone could not
   * delete all of its own; the next start of the app does.
   */
  erase(): Promise<'done' | 'partly'>;
}

/**
 * How far `erase` got: the server was asked, or it has forgotten this phone. `pages`: only saved
 * pages are left to delete, since the user follows something again. `askedAgain`: `asked`, with
 * such pages left from the time before.
 */
type Erasing = 'asked' | 'gone' | 'pages' | 'askedAgain';

export interface FanOptions {
  /** app.db */
  db: SqlDb;
  kv: KeyValue;
  baseUrl: string;
  /** Our project at Expo, or null for a build that cannot be notified. */
  projectId: string | null;
}

export async function openFan({ db, kv, baseUrl, projectId }: FanOptions): Promise<Fan> {
  let locale: Locale = 'en';
  let isBack = false;
  const wakes = new Set<(why: Wake) => void>();
  const wake = (why: Wake): void => {
    for (const listener of [...wakes]) listener(why);
  };

  const mark = (at: Erasing): Promise<void> => kv.set('erase', at);
  /** Something was left on the phone when all was deleted, if only the mark of it. */
  let partly = false;
  /** A mark that stays would take along at the next start what is new by then. */
  const unmark = (): Promise<void> => kv.remove('erase').catch(() => void (partly = true));
  let erasing: Promise<'done' | 'partly'> | null = null;
  let beginning: Promise<void> | null = null;
  /**
   * What is remembered from now on is new, and must not go when the rest is deleted. So the next
   * start may delete only saved pages; but then all the rest must be known to be gone. What the
   * phone could not empty before is written again, and until that works the mark stays.
   */
  function beginAgain(): void {
    if (!partly || erasing) return;
    beginning ??= Promise.all([follows.save(), push.save(), device.save()])
      .then(() => mark('pages'))
      .then(
        () => void (partly = false),
        () => {},
      )
      .finally(() => (beginning = null));
  }
  /** Only when there is something new. */
  function tryBeginAgain(): void {
    if (follows.state().follows.length > 0 || push.state().wanted !== null) beginAgain();
  }

  const device = createFanDevice({
    baseUrl,
    locale: () => locale,
    onRegistered(told) {
      follows.resend();
      push.registered(told);
      beginAgain();
    },
  });
  const follows = await openFollows(kv, device);
  const followed = (): ReadonlySet<string> => new Set(follows.state().follows.map((f) => f.slug));
  const data = createFanData({
    cache: await openFanCache(db, followed),
    onGone: follows.siteGone,
    onSeen: follows.siteSeen,
  });
  const push = await openPush({ kv, device, projectId, locale: () => locale });
  follows.subscribe(tryBeginAgain);
  push.subscribe(tryBeginAgain);

  /** What the phone has itself. All of it is tried; false when something is left. */
  async function wipe(): Promise<boolean> {
    const results = await Promise.allSettled([data.clear(), follows.clear(), push.clear()]);
    // Last: it lets the phone register again, and by now nothing old is left to be sent.
    results.push(...(await Promise.allSettled([device.forget()])));
    return results.every(({ status }) => status === 'fulfilled');
  }
  async function erase(): Promise<'done' | 'partly'> {
    // Its mark must not come after ours.
    await beginning;
    const before = await kv.get<Erasing>('erase');
    // After `gone` the server knows nothing, and the phone has nothing new.
    if (before !== 'gone') await mark(before === null ? 'asked' : 'askedAgain');
    try {
      await device.remove();
    } catch (err) {
      await (before === null ? kv.remove('erase') : mark(before)).catch(() => {});
      // The server may have done it, and only its answer was lost. Then it hears all again.
      follows.resend();
      throw err;
    }
    await mark('gone').catch(() => {});
    partly = !(await wipe());
    if (partly) {
      // If it did not work before. Without it the next start would keep what is left.
      await mark('gone').catch(() => {});
      return 'partly';
    }
    await unmark();
    return 'done';
  }
  // The app ended in the middle of it, or the phone could not delete something.
  let unfinished = await kv.get<Erasing>('erase');
  let asked = unfinished === 'asked' || unfinished === 'askedAgain';
  // Without a credential the server knows nothing of this phone: only the mark was not written.
  if (asked && (await device.credential().catch(() => undefined)) === null) {
    unfinished = 'gone';
    asked = false;
  }
  if (unfinished !== null && unfinished !== 'asked') {
    partly = !(await (unfinished === 'gone'
      ? wipe()
      : data.clear().then(
          () => true,
          () => false,
        )));
    if (!partly && !asked) await unmark();
  }
  const pagesLeft = partly;

  const api = createPublicClient({
    baseUrl,
    fetch: limitedFetch(),
    // The answers may be kept for 30 seconds, and iOS does. Too old for a match in play.
    headers: { 'cache-control': 'no-cache' },
    deviceCredential: device.credential,
  });

  const loadMatch = (slug: string, id: string, how: How): Promise<void> =>
    data.load(keys.match(slug, id), () => api.site(slug).fixture(id), how);

  /** When each match had its turn to be fetched by itself, counted. */
  const turns = new Map<string, number>();
  let turn = 0;
  /** The matches that have waited longest. */
  function nextOf(ids: string[]): string[] {
    const waited = [...ids].sort((a, b) => (turns.get(a) ?? 0) - (turns.get(b) ?? 0));
    const chosen = waited.slice(0, SINGLE);
    for (const id of chosen) turns.set(id, ++turn);
    return chosen;
  }

  async function fetchLive(slug: string, ids: string[]): Promise<void> {
    const isOver = (id: string) => data.known(id)?.fixture.status === 'COMPLETED';
    // No list has both.
    await Promise.all([
      fetchFrom(
        slug,
        'upcoming',
        ids.filter((id) => !isOver(id)),
      ),
      fetchFrom(slug, 'results', ids.filter(isOver)),
    ]);
  }
  async function fetchFrom(slug: string, view: ListView, ids: string[]): Promise<void> {
    if (ids.length <= SINGLE) {
      await Promise.all(ids.map((id) => loadMatch(slug, id, 'poll')));
      return;
    }
    const key = keys.many(slug, view);
    const query = { ...MANY, view };
    await data.load(key, () => api.site(slug).fixtures(query), 'poll');
    const { data: page, failure } = data.entry<{ items: PublicFixture[] }>(key);
    if (failure !== null || !page) return;
    // In the other list by now, or too far down this one.
    const others = ids.filter((id) => !page.items.some((item) => item.id === id));
    await Promise.all(nextOf(others).map((id) => loadMatch(slug, id, 'poll')));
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
    push,
    site: api.site,
    directory: (query?: PublicDirectoryQuery) => api.directory(query),
    start(first) {
      locale = first;
      if (asked) {
        follows.resend();
        void (pagesLeft ? mark('pages') : kv.remove('erase')).catch(() => {});
      }
      follows.start();
      return push.start();
    },
    setLocale(next) {
      if (next === locale) return;
      locale = next;
      void push.sync();
    },
    back() {
      if (isBack) return;
      isBack = true;
      wentToBack();
      push.toBack();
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
      tryBeginAgain();
      follows.retry();
      push.toFront();
      wake('front');
    },
    connected() {
      live.renew();
      follows.retry();
      void push.sync();
      wake('network');
    },
    erase: () => (erasing ??= erase().finally(() => (erasing = null))),
    inFront: () => !isBack,
    onWake(listener) {
      wakes.add(listener);
      return () => wakes.delete(listener);
    },
  };
}
