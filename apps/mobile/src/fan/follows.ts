import { ApiError, type Follow, type FollowKind } from '@ss/sdk';
import type { KeyValue } from '@/db/key-value';
import type { FanDevice } from './device';
import { isId, isSlug } from './ids';
import { steadyNow } from './steady';

/** As many as the server takes. */
export const MAX_FOLLOWS = 200;
/** Between tries that nothing else sets off; doubled each time. */
const WAIT_MS = 60_000;
const MAX_WAIT_MS = 60 * 60_000;

export class TooManyFollows extends Error {
  constructor() {
    super('This phone follows as much as it can');
    this.name = 'TooManyFollows';
  }
}

export interface FollowsState {
  /** All of them, also those of an organisation that is not public now. The truth. */
  follows: readonly Follow[];
  /** The organisations that had no public site when they were last asked for. */
  hidden: readonly string[];
  /** Those of them that the user has not been told about. */
  untold: readonly { slug: string; name: string | null }[];
}

/** As it is saved. */
interface Saved extends FollowsState {
  /** The server has this list, as far as it takes it. */
  sent: boolean;
  /** It left something out, which it may show later. */
  partly: boolean;
}

const NONE: Saved = { follows: [], hidden: [], untold: [], sent: true, partly: false };
const KINDS: readonly FollowKind[] = ['TEAM', 'COMPETITION', 'FIXTURE'];

const same = (a: Follow, b: Follow): boolean =>
  a.kind === b.kind && a.targetId === b.targetId && a.slug === b.slug;

/** What is left of a damaged one is not trusted. */
function isSaved(value: unknown): value is Saved {
  const { follows, hidden, untold } = (value ?? {}) as Record<keyof Saved, unknown>;
  const every = (list: unknown, check: (item: Record<string, unknown>) => boolean): boolean =>
    Array.isArray(list) && list.every((item) => typeof item === 'object' && item && check(item));
  return (
    every(
      follows,
      (f) => isSlug(f.slug) && isId(f.targetId) && KINDS.includes(f.kind as FollowKind),
    ) &&
    Array.isArray(hidden) &&
    hidden.every(isSlug) &&
    every(untold, (site) => isSlug(site.slug))
  );
}

export interface FollowStore {
  subscribe(listener: () => void): () => void;
  state(): FollowsState;
  /**
   * Resolves once the phone has saved it; it is sent after. Rejects with `TooManyFollows`, or
   * when the phone cannot save it: then nothing has changed.
   */
  change(add: readonly Follow[], remove?: readonly Follow[]): Promise<void>;
  /** Follows it, or no longer. As `change`. */
  toggle(follow: Follow): Promise<void>;
  /** The first try since the app started. */
  start(): void;
  /** Something changed that may let a list through that could not be sent. */
  retry(): void;
  /** The server has a new phone, without this list. */
  resend(): void;
  siteGone(slug: string, name: string | null): void;
  siteSeen(slug: string): void;
  /** The user has been told about the sites that are gone. */
  told(): void;
  /** Writes the list down again. Rejects when the phone cannot. */
  save(): Promise<void>;
  /**
   * Follows nothing any more, without telling the server. Rejects when the phone cannot save
   * it, but the app has forgotten it.
   */
  clear(): Promise<void>;
}

/**
 * What this phone follows. The list on the phone is the truth: it is saved first and then sent
 * as a whole. The server's answer is only what the public sites show at that moment, so it
 * never changes the list.
 */
export async function openFollows(kv: KeyValue, device: FanDevice): Promise<FollowStore> {
  const found = await kv.get<unknown>('follows');
  let now: Saved = isSaved(found) ? found : NONE;
  const listeners = new Set<() => void>();
  let changing: Promise<unknown> = Promise.resolve();
  let sending = false;
  let failures = 0;
  /** Before this nothing is sent, whatever happens: the server said so. */
  let closedUntil = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function set(next: Saved): void {
    now = next;
    for (const listener of [...listeners]) listener();
  }
  /** One after the other, each from what the one before it saved. */
  function update(make: (from: Saved) => Saved, mustSave: boolean): Promise<void> {
    const result = changing.then(async () => {
      const next = make(now);
      if (next === now) return;
      try {
        await kv.set('follows', next);
      } catch (err) {
        if (mustSave) throw err;
      }
      set(next);
    });
    changing = result.catch(() => {});
    return result;
  }

  async function send(): Promise<void> {
    if (sending || now.sent || steadyNow() < closedUntil) return;
    sending = true;
    clearTimeout(timer);
    try {
      while (!now.sent) {
        const { follows } = now;
        const kept = await device.run((phone) => phone.setFollows([...follows]));
        failures = 0;
        const partly = Array.isArray(kept) && kept.length < follows.length;
        // Changed since: then the new list goes next.
        await update(
          (from) => (from.follows === follows ? { ...from, sent: true, partly } : from),
          false,
        );
      }
    } catch (err) {
      const wait = Math.min(WAIT_MS * 2 ** failures, MAX_WAIT_MS);
      failures += 1;
      if (err instanceof ApiError && err.status === 429) closedUntil = steadyNow() + wait;
      timer = setTimeout(() => void send(), wait);
    } finally {
      sending = false;
    }
  }

  const change: FollowStore['change'] = async (add, remove = []) => {
    await update((from) => {
      const kept = from.follows.filter((f) => !remove.some((r) => same(r, f)));
      const added = add.filter((f) => !kept.some((k) => same(k, f)));
      if (added.length === 0 && kept.length === from.follows.length) return from;
      if (added.length > 0 && kept.length + added.length > MAX_FOLLOWS) throw new TooManyFollows();
      const plain = added.map(({ slug, kind, targetId }) => ({ slug, kind, targetId }));
      return { ...from, follows: [...kept, ...plain], sent: false };
    }, true);
    void send();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => now,
    change,
    async toggle(follow) {
      // Decided when it is its turn: two in quick succession are on and off.
      await update((from) => {
        const without = from.follows.filter((f) => !same(f, follow));
        if (without.length < from.follows.length) return { ...from, follows: without, sent: false };
        if (without.length >= MAX_FOLLOWS) throw new TooManyFollows();
        const { slug, kind, targetId } = follow;
        return { ...from, follows: [...without, { slug, kind, targetId }], sent: false };
      }, true);
      void send();
    },
    start() {
      void (async () => {
        // A keychain that cannot be read now says nothing.
        const known = await device.credential().then(
          (credential) => credential !== null,
          () => null,
        );
        // iOS keeps the credential of an app that was deleted. The server then still has the
        // list of before, and would notify of what this phone does not follow. The other way
        // round, a phone restored from a backup has the list, but the server does not know it.
        const reinstalled = found === null && known === true;
        const restored = now.follows.length > 0 && known === false;
        const again = reinstalled || restored;
        if (again || now.partly) {
          await update((from) => ({ ...from, sent: false, partly: false }), false);
        }
        await send();
      })().catch(() => {});
    },
    retry: () => void send(),
    resend() {
      // What is being sent just now goes to the new phone.
      if (sending || now.follows.length === 0) return;
      void update((from) => ({ ...from, sent: false }), false).then(send);
    },
    siteGone(slug, name) {
      void update((from) => {
        if (from.hidden.includes(slug) || !from.follows.some((f) => f.slug === slug)) return from;
        const untold = [...from.untold, { slug, name }];
        return { ...from, hidden: [...from.hidden, slug], untold };
      }, false);
    },
    siteSeen(slug) {
      if (!now.hidden.includes(slug)) return;
      void update(
        (from) => ({
          ...from,
          hidden: from.hidden.filter((s) => s !== slug),
          untold: from.untold.filter((site) => site.slug !== slug),
          // The server left its follows out while it was gone.
          sent: false,
        }),
        false,
      ).then(send);
    },
    told() {
      void update((from) => (from.untold.length > 0 ? { ...from, untold: [] } : from), false);
    },
    save() {
      const result = changing.then(() => kv.set('follows', now));
      changing = result.catch(() => {});
      return result;
    },
    async clear() {
      clearTimeout(timer);
      failures = 0;
      let failure: unknown = null;
      await update(() => NONE, true).catch((err: unknown) => {
        failure = err;
        set(NONE);
      });
      if (failure !== null) throw failure;
    },
  };
}
