import type { DeviceCredential } from '@ss/sdk';
import {
  createLiveClient,
  MAX_WATCHED_MATCHES,
  type LiveClient,
  type LiveMatch,
} from '@ss/sdk/live';

/**
 * Without a connection the matches are fetched about this often. Each phone waits up to a third
 * less or more, each time: they all lose the server at the same moment, and must not all ask it at
 * the same moment after that.
 */
const POLL_MS = 30_000;
const pollDelay = (): number => POLL_MS * (2 / 3 + (2 / 3) * Math.random());
/** From one page to the next the connection stays. */
const LINGER_MS = 500;

/** A match on screen that is in play, or about to be. */
export interface Watched {
  slug: string;
  id: string;
  /** Lower goes first when there are too many. */
  rank: number;
}

export interface LiveHubOptions {
  baseUrl: string;
  deviceCredential: DeviceCredential;
  onMatch: (match: LiveMatch) => void;
  /** The server can be reached, maybe again. */
  onOnline: () => void;
  /** Fetches these matches of one site. */
  fetch: (slug: string, ids: string[]) => Promise<void>;
}

/**
 * The one connection for live scores. It is open only while a page on screen watches a match
 * and the app is in front. While it does not work, the matches are fetched instead.
 */
export function createLiveHub(options: LiveHubOptions) {
  const { baseUrl, deviceCredential, onMatch, onOnline, fetch } = options;
  /** By the page that wants them. */
  const wanted = new Map<object, readonly Watched[]>();
  /** What the connection was told to watch: match to site. */
  let watching = new Map<string, string>();
  let client: LiveClient | null = null;
  let front = true;
  let closing: ReturnType<typeof setTimeout> | undefined;
  let polling: ReturnType<typeof setTimeout> | undefined;
  let fetching = false;

  function chosen(): Map<string, string> {
    const all = [...wanted.values()].flat().sort((a, b) => a.rank - b.rank);
    const found = new Map<string, string>();
    for (const { slug, id } of all) {
      if (found.size < MAX_WATCHED_MATCHES) found.set(id, slug);
    }
    return found;
  }
  const bySite = (matches: Iterable<readonly [string, string]>): Map<string, string[]> => {
    const sites = new Map<string, string[]>();
    for (const [id, slug] of matches) sites.set(slug, [...(sites.get(slug) ?? []), id]);
    return sites;
  };

  async function poll(): Promise<void> {
    if (fetching) return;
    fetching = true;
    try {
      await Promise.all([...bySite(watching)].map(([slug, ids]) => fetch(slug, ids)));
    } finally {
      fetching = false;
    }
  }
  function startPolling(): void {
    polling = setTimeout(() => {
      startPolling();
      void poll().catch(() => {});
    }, pollDelay());
  }
  function stopPolling(): void {
    clearTimeout(polling);
    polling = undefined;
  }

  function close(): void {
    clearTimeout(closing);
    closing = undefined;
    stopPolling();
    client?.close();
    client = null;
    watching = new Map();
  }

  function open(): void {
    const own = createLiveClient({
      baseUrl,
      deviceCredential,
      onMatch,
      onStatus(status) {
        if (status === 'online') {
          stopPolling();
          onOnline();
        } else if (polling === undefined) startPolling();
      },
    });
    client = own;
  }

  function apply(): void {
    const next = front ? chosen() : new Map<string, string>();
    if (next.size === 0) {
      if (!front) close();
      else if (client) closing ??= setTimeout(close, LINGER_MS);
      return;
    }
    clearTimeout(closing);
    closing = undefined;
    if (!client) open();
    const before = watching;
    watching = next;
    const left = [...before.keys()].filter((id) => next.get(id) !== before.get(id));
    if (left.length > 0) client?.unwatch(left);
    for (const [slug, ids] of bySite([...next].filter(([id, s]) => before.get(id) !== s))) {
      client?.watch(slug, ids);
    }
  }

  return {
    /** Says what a page shows now; nothing when it is not on screen any more. */
    want(page: object, matches: readonly Watched[]): void {
      if (matches.length > 0) wanted.set(page, matches);
      else wanted.delete(page);
      apply();
    },
    toBack(): void {
      front = false;
      close();
    },
    toFront(): void {
      front = true;
      apply();
    },
    /** A connection can look alive for 85 seconds after its network has gone. */
    renew(): void {
      if (!client) return;
      close();
      apply();
    },
  };
}

export type LiveHub = ReturnType<typeof createLiveHub>;
