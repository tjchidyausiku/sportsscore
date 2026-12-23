import { io, type Socket } from 'socket.io-client';
import { deviceHeaders, type DeviceCredential } from './devices';
import { apiBase } from './http';
import type { PublicFixture, PublicMatch, PublicTimelineEvent } from './public';

/** A match as it is now: replace what is shown with it. */
export interface LiveMatch {
  slug: string;
  fixture: PublicFixture;
  lineups: PublicMatch['lineups'];
  timeline: PublicTimelineEvent[];
}

/**
 * `connecting`: at first, and right after the connection is lost. `offline`: an
 * attempt failed; it goes on trying. `online`: matches arrive. A connection that dies
 * without a word, as when the signal goes, can stay `online` for up to 85 seconds.
 */
export type LiveStatus = 'connecting' | 'online' | 'offline';

export interface LiveClientOptions {
  /** API origin, e.g. `http://localhost:4000`; `/v1/live` is added here. */
  baseUrl: string;
  /** Asked for on every connection. Of more than 3 of one phone, the oldest are ended. */
  deviceCredential?: DeviceCredential;
  /** Each match when it is first watched, after a reconnect, and on every change. */
  onMatch: (match: LiveMatch) => void;
  /** Called when the status changes, first with `connecting`. */
  onStatus?: (status: LiveStatus) => void;
}

export interface LiveClient {
  /** Matches of the site `slug`. Those the site does not show are left out in silence. */
  watch(slug: string, ids: readonly string[]): void;
  unwatch(ids: readonly string[]): void;
  /** For good: nothing is called after it. */
  close(): void;
}

/** As many as the API lets one connection watch; more are ignored. */
export const MAX_WATCHED_MATCHES = 50;

type Ack = { ok: true } | { error: string };
interface FromServer {
  match: (match: LiveMatch) => void;
}
interface ToServer {
  watch: (body: { slug: string; fixtureIds: string[] }, ack: (answer: Ack) => void) => void;
  unwatch: (body: { fixtureIds: string[] }) => void;
}

const ANSWER_MS = 10_000;
/** After an answer that may be another one later. */
const RETRY_MS = 15_000;
const RETRYABLE = ['rate.limited', 'errors.unknown'];

/** Every platform has these; the package has no typings of any. */
const timers = globalThis as unknown as {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
};

/**
 * Live scores for anyone, without an account: connects at once, reconnects by
 * itself and then watches the same matches again.
 */
export function createLiveClient(options: LiveClientOptions): LiveClient {
  /** The site of each watched match. Kept here, so it outlives connections. */
  const watched = new Map<string, string>();
  const retries = new Set<unknown>();
  let status: LiveStatus | null = null;
  let closed = false;

  function setStatus(next: LiveStatus): void {
    if (closed || status === next) return;
    status = next;
    options.onStatus?.(next);
  }

  function later(run: () => void): void {
    // Some spread, or all phones would come back in the same moment.
    const ms = RETRY_MS * (0.5 + Math.random());
    const timer = timers.setTimeout(() => {
      retries.delete(timer);
      run();
    }, ms);
    retries.add(timer);
  }

  // The library takes a path in the address for something else.
  const [, origin = '', path = ''] = /^(\w+:\/\/[^/]+)(.*)$/.exec(apiBase(options.baseUrl)) ?? [];
  const socket: Socket<FromServer, ToServer> = io(origin, {
    path: `${path}/live`,
    transports: ['websocket'],
    forceNew: true,
    autoConnect: false,
    reconnectionDelayMax: 10_000,
    auth: (send) => void deviceHeaders(options.deviceCredential).then(send),
  });

  function ask(slug: string, ids: readonly string[]): void {
    socket
      .timeout(ANSWER_MS)
      .emit('watch', { slug, fixtureIds: [...ids] }, (noAnswer: Error | null, answer?: Ack) => {
        const failed =
          noAnswer !== null || (answer && 'error' in answer && RETRYABLE.includes(answer.error));
        // A lost connection needs no retry: all are asked for again when it is back.
        if (!failed || !socket.connected) return;
        const id = socket.id;
        later(() => {
          const still = ids.filter((i) => watched.get(i) === slug);
          if (still.length > 0 && socket.connected && socket.id === id) ask(slug, still);
        });
      });
  }

  socket.on('connect', () => {
    setStatus('online');
    const bySlug = new Map<string, string[]>();
    for (const [id, slug] of watched) bySlug.set(slug, [...(bySlug.get(slug) ?? []), id]);
    for (const [slug, ids] of bySlug) ask(slug, ids);
  });
  socket.on('match', (match) => {
    // One may be on its way when it is unwatched.
    if (!closed && watched.has(match.fixture.id)) options.onMatch(match);
  });
  /** The library gives up when the server itself refused or ended it. */
  const comeBack = (): void => {
    if (!closed && !socket.active) later(() => socket.connect());
  };
  socket.on('disconnect', () => {
    setStatus('connecting');
    comeBack();
  });
  socket.on('connect_error', () => {
    setStatus('offline');
    comeBack();
  });

  setStatus('connecting');
  socket.connect();

  return {
    watch(slug, ids) {
      const added: string[] = [];
      for (const id of new Set(ids)) {
        if (closed || (!watched.has(id) && watched.size >= MAX_WATCHED_MATCHES)) continue;
        watched.set(id, slug);
        added.push(id);
      }
      if (added.length > 0 && socket.connected) ask(slug, added);
    },
    unwatch(ids) {
      const removed = [...new Set(ids)].filter((id) => watched.delete(id));
      if (removed.length > 0 && socket.connected) socket.emit('unwatch', { fixtureIds: removed });
    },
    close() {
      closed = true;
      watched.clear();
      for (const timer of retries) timers.clearTimeout(timer);
      retries.clear();
      socket.disconnect();
    },
  };
}
