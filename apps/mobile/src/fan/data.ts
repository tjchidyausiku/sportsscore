import {
  ApiError,
  type Page,
  type PublicFixture,
  type PublicMatch,
  type PublicSite,
} from '@ss/sdk';
import type { LiveMatch } from '@ss/sdk/live';
import { noAnswer } from '@/api/http';
import { createBook, isNewer, type Known } from './book';
import type { FanCache } from './cache';
import { keys, kindOf, NAMING, slugOf } from './keys';
import { fits, isDetail, isFixture, plainFixture } from './shapes';
import { steadyNow } from './steady';

/** Something asked for so recently is not asked for again; the API's answers hold as long. */
const FRESH_MS = 30_000;
/** After a failure a page that is opened again tries sooner. */
const RETRY_MS = 5000;
/** After "too many requests" nothing is asked for by itself. */
const QUIET_MS = 60_000;
/** A match changes several times in a row; it is written down once. */
const SAVE_MS = 1000;
/** The server's answers can be this old, so names may still arrive with one just asked for. */
const SETTLED_MS = 60_000;

/**
 * - `unreachable`: no answer, or none that can be used; the next try may work.
 * - `missing`: the site has no such thing (any more).
 * - `unpublished`: the organisation has no public site (any more).
 */
export type Failure = 'unreachable' | 'missing' | 'unpublished';

/** One answer of the public API as the app has it. Replaced as a whole on every change. */
export interface Entry<T = unknown> {
  data: T | null;
  /** When `data` was asked for, by the phone's clock; null without any. */
  at: number | null;
  /** How the last try ended; null when it went well or there was none. */
  failure: Failure | null;
  loading: boolean;
}

const EMPTY: Entry = { data: null, at: null, failure: null, loading: false };

/**
 * - `stale`: unless it was asked for just now, or the server wants quiet.
 * - `retry`: as `stale`, but also what failed just now.
 * - `poll`: unless the server wants quiet.
 * - `pull`: in any case; somebody asked for it.
 */
export type How = 'stale' | 'retry' | 'poll' | 'pull';

interface Held {
  entry: Entry;
  order: number;
  /** Looked for on the phone. */
  read: Promise<void> | null;
  running: Promise<void> | null;
  triedAt: number;
}

export interface FanDataOptions {
  cache: FanCache;
  /** An organisation has no public site any more. `name` is null when it was never seen. */
  onGone(slug: string, name: string | null): void;
  /** It has one again, or still. */
  onSeen(slug: string): void;
}

/**
 * Everything the fan's pages show. Answers and live messages about a match come from several
 * sides and in any order; what counts is decided here, once for all pages.
 *
 * `order` says what was asked for later. What was kept on the phone comes before anything of
 * this run of the app: it has its time (13 digits), and questions count from 16 digits on.
 */
export function createFanData({ cache, onGone, onSeen }: FanDataOptions) {
  let count = 1e15;
  const next = (): number => ++count;
  const all = new Map<string, Held>();
  const book = createBook();
  /** When the last answer said that a site is gone. */
  const gone = new Map<string, number>();
  /** The last message of each match, for a page whose answer is still on its way. */
  const messages = new Map<string, LiveMatch>();
  const listeners = new Set<() => void>();
  /** What was asked for before this must not come back: everything was deleted. */
  let cleared = 0;
  let version = 0;
  let quietUntil = -Infinity;
  /** What to write down soon. */
  const unsaved = new Set<string>();
  let saving: ReturnType<typeof setTimeout> | undefined;

  function tell(): void {
    version += 1;
    for (const listener of [...listeners]) listener();
  }
  function held(key: string): Held {
    let found = all.get(key);
    if (!found) {
      found = { entry: EMPTY, order: 0, read: null, running: null, triedAt: -Infinity };
      all.set(key, found);
    }
    return found;
  }
  function change(key: string, over: Partial<Entry>): void {
    const own = held(key);
    own.entry = { ...own.entry, ...over };
    tell();
  }

  /** The matches in an answer. */
  function fixturesIn(key: string, data: unknown): PublicFixture[] {
    if (kindOf(key) === 'fixtures') return (data as Page<PublicFixture>).items;
    if (kindOf(key) !== 'match') return [];
    const match = data as PublicMatch;
    return [match, ...match.pastMeetings];
  }
  /** A match as a message told it, when the answer is from before that. */
  function withMessage(key: string, answer: unknown): unknown {
    if (kindOf(key) !== 'match') return answer;
    const match = answer as PublicMatch;
    const last = messages.get(match.id);
    if (!last || last.fixture.revision <= match.revision) return answer;
    const { fixture, lineups, timeline } = last;
    return { ...match, ...fixture, lineups, timeline };
  }
  /** Takes in an answer, unless something newer is there. */
  function take(key: string, answer: unknown, order: number, at: number, kept: boolean): boolean {
    const data = withMessage(key, answer);
    for (const fixture of fixturesIn(key, data)) book.take(slugOf(key), fixture, order, kept);
    const own = held(key);
    const old = own.entry.data;
    const newer =
      old === null ||
      (kindOf(key) === 'match'
        ? isNewer(
            { revision: (old as PublicMatch).revision, order: own.order },
            { revision: (data as PublicMatch).revision, order },
          )
        : order >= own.order);
    if (!newer) return false;
    own.order = order;
    change(key, { data, at });
    return true;
  }

  function save(key: string): void {
    let { data } = held(key).entry;
    const { at } = held(key).entry;
    if (data === null || at === null) return;
    if (kindOf(key) === 'fixtures') {
      // Without a connection the list is all there is, so it is saved with the latest scores.
      const page = data as Page<PublicFixture>;
      data = { ...page, items: page.items.map((f) => book.get(f.id)?.fixture ?? plainFixture(f)) };
    }
    void cache.write(key, data, at);
  }
  function flush(): void {
    clearTimeout(saving);
    saving = undefined;
    for (const key of unsaved) save(key);
    unsaved.clear();
  }

  /** Looks on the phone, once. */
  function read(key: string): Promise<void> {
    const own = held(key);
    own.read ??= cache.read(key).then((row) => {
      // Asked for and answered meanwhile, or gone.
      if (!row || all.get(key) !== own || own.entry.data !== null || gone.has(slugOf(key))) return;
      if (fits(key, row.value)) take(key, row.value, row.at, row.at, true);
    });
    return own.read;
  }

  function forgetMessages(slug: string): void {
    for (const [id, message] of messages) if (message.slug === slug) messages.delete(id);
  }
  function siteGone(slug: string, order: number): void {
    const name = (all.get(keys.site(slug))?.entry.data as PublicSite | undefined)?.name ?? null;
    gone.set(slug, order);
    book.forget(slug);
    forgetMessages(slug);
    for (const [key, own] of all) {
      if (slugOf(key) !== slug) continue;
      unsaved.delete(key);
      own.order = order;
      own.entry = { ...EMPTY, failure: 'unpublished', loading: own.entry.loading };
    }
    void cache.removeSite(slug);
    onGone(slug, name);
    tell();
  }

  /** The site shows no players: what the phone still has with names in it goes. */
  function dropNames(slug: string, askedAt: number): void {
    const before = askedAt - SETTLED_MS;
    forgetMessages(slug);
    void cache.removeSite(slug, { kinds: NAMING, before });
    for (const [key, own] of all) {
      if (slugOf(key) !== slug || !NAMING.includes(kindOf(key))) continue;
      if (own.entry.at !== null && own.entry.at < before) change(key, { data: null, at: null });
    }
  }

  function failed(key: string, order: number, err: unknown): void {
    const { status, message } = err instanceof ApiError ? err : { status: 0, message: '' };
    if (status === 429) quietUntil = steadyNow() + QUIET_MS;
    if (order < (gone.get(slugOf(key)) ?? 0)) return;
    if (status === 404 && message === 'sites.notFound') return siteGone(slugOf(key), order);
    if (status === 404 && message.endsWith('.notFound')) {
      unsaved.delete(key);
      void cache.remove(key);
      held(key).order = order;
      return change(key, { data: null, at: null, failure: 'missing' });
    }
    change(key, { failure: 'unreachable' });
  }

  async function ask(key: string, question: () => Promise<unknown>): Promise<void> {
    const order = next();
    const at = Date.now();
    const slug = slugOf(key);
    change(key, { loading: true });
    try {
      const answer = await question();
      if (order < cleared) return;
      if (!fits(key, answer)) throw noAnswer();
      const goneAt = gone.get(slug);
      // Asked before the site went.
      if (goneAt !== undefined && order < goneAt) return;
      gone.delete(slug);
      onSeen(slug);
      if (kindOf(key) === 'site' && !(answer as PublicSite).showPlayers) dropNames(slug, at);
      if (take(key, answer, order, at, false)) save(key);
      // Also when a message was newer: the page is as it is now.
      change(key, { failure: null, at });
    } catch (err) {
      if (order > cleared) failed(key, order, err);
    } finally {
      if (order > cleared) {
        const own = held(key);
        own.running = null;
        own.triedAt = steadyNow();
        change(key, { loading: false });
      }
    }
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Another number after every change. */
    version: (): number => version,
    entry: <T>(key: string): Entry<T> => (all.get(key)?.entry ?? EMPTY) as Entry<T>,
    read,
    /** Shows what is on the phone, then asks for it. Never rejects: see `Entry.failure`. */
    async load(key: string, question: () => Promise<unknown>, how: How): Promise<void> {
      await read(key);
      const own = held(key);
      if (own.running) return own.running;
      const failed = own.entry.failure === 'unreachable';
      const wait = !failed ? FRESH_MS : how === 'retry' ? 0 : RETRY_MS;
      const since = steadyNow() - own.triedAt;
      if ((how === 'stale' || how === 'retry') && since < wait) return;
      if (how !== 'pull' && steadyNow() < quietUntil) {
        // As if it had been asked for: the page says so, and it is tried again later.
        if (own.entry.failure === null) change(key, { failure: 'unreachable' });
        return;
      }
      own.running = ask(key, question);
      return own.running;
    },
    /** What is known of a match by its id, if anything. */
    known: (id: string): Known | undefined => book.get(id),
    /** The match as last known: newer than the list or page it is in, maybe. */
    newest: (fixture: PublicFixture): Known =>
      book.get(fixture.id) ?? { fixture, order: 0, clock: null },
    /** Before asking for a further page of matches. Give what it returns to `learn`. */
    begin: next,
    /** Matches of a page that is not kept, so that they are compared with the others. */
    learn(slug: string, fixtures: readonly PublicFixture[], order: number): void {
      if (order < cleared || order < (gone.get(slug) ?? 0)) return;
      for (const fixture of fixtures) book.take(slug, fixture, order, false);
      tell();
    },
    /** For how long the server still wants to be left alone; 0 when it does not. */
    quietFor: (): number => Math.max(0, quietUntil - steadyNow()),
    /** A live message. */
    message(live: LiveMatch): void {
      const { slug, fixture, lineups, timeline } = live;
      if (gone.has(slug) || !isFixture(fixture) || !isDetail({ lineups, timeline })) return;
      const order = next();
      if (!book.take(slug, fixture, order, false)) return;
      messages.set(fixture.id, live);
      for (const [key, own] of all) {
        const { data } = own.entry;
        if (slugOf(key) !== slug || data === null) continue;
        if (key === keys.match(slug, fixture.id)) {
          const { pastMeetings } = data as PublicMatch;
          const match: PublicMatch = { ...fixture, lineups, timeline, pastMeetings };
          own.order = order;
          own.entry = { ...own.entry, data: match, at: Date.now(), failure: null };
        } else if (kindOf(key) === 'fixtures') {
          // So that the list is right without a connection too. It stays as old as it is.
          const page = data as Page<PublicFixture>;
          if (!page.items.some(({ id }) => id === fixture.id)) continue;
          const items = page.items.map((item) =>
            item.id === fixture.id ? plainFixture(fixture) : item,
          );
          own.entry = { ...own.entry, data: { ...page, items } };
        } else continue;
        unsaved.add(key);
      }
      if (unsaved.size > 0) saving ??= setTimeout(flush, SAVE_MS);
      tell();
    },
    flush,
    /** Forgets every answer, here and on the phone. Rejects when the phone cannot delete them. */
    clear(): Promise<void> {
      cleared = next();
      clearTimeout(saving);
      saving = undefined;
      unsaved.clear();
      all.clear();
      book.clear();
      gone.clear();
      messages.clear();
      tell();
      return cache.clear();
    },
  };
}

export type FanData = ReturnType<typeof createFanData>;
