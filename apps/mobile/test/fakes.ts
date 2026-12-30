import { DatabaseSync } from 'node:sqlite';
import type { SqlDb, SqlValue } from '@ss/scoring';
import type { LiveClientOptions, LiveMatch, LiveStatus } from '@ss/sdk/live';
import type { NetworkState } from 'expo-network';

/** The edges of the app: everything here stands in for the phone or the network. */

// --- SQLite ------------------------------------------------------------------

const databases = new Map<string, DatabaseSync>();

function adapt(db: DatabaseSync): SqlDb {
  const check = (source: string, params: SqlValue[] = []) => {
    if (disk.broken?.test(`${source} ${params.join(' ')}`)) throw new Error('disk I/O error');
  };
  const self: SqlDb = {
    async execAsync(source) {
      check(source);
      db.exec(source);
    },
    async runAsync(source: string, params: SqlValue[]) {
      await disk.busy;
      check(source, params);
      return db.prepare(source).run(...params);
    },
    async getFirstAsync<T>(source: string, params: SqlValue[]) {
      await disk.reading();
      check(source, params);
      return (db.prepare(source).get(...params) ?? null) as T | null;
    },
    async getAllAsync<T>(source: string, params: SqlValue[]) {
      await disk.reading();
      check(source, params);
      return db.prepare(source).all(...params) as T[];
    },
    async withTransactionAsync(task) {
      await self.execAsync('BEGIN');
      try {
        await task();
        await self.execAsync('COMMIT');
      } catch (err) {
        await self.execAsync('ROLLBACK');
        throw err;
      }
    },
  };
  return self;
}

/** The files of the phone: they outlive a restart of the app, but not a test. */
export const disk = {
  /** Statements that match this, parameters included, fail. */
  broken: null as RegExp | null,
  /** Writes wait for this. */
  busy: Promise.resolve(),
  /** How long a read takes. */
  readMs: 0,
  reading: async (): Promise<void> => {
    if (disk.readMs > 0) await new Promise((resolve) => setTimeout(resolve, disk.readMs));
  },
  raw(name: string): DatabaseSync {
    const db = databases.get(name) ?? new DatabaseSync(':memory:');
    databases.set(name, db);
    return db;
  },
  open: (name: string): SqlDb => adapt(disk.raw(name)),
  /** Everything stored, as text. */
  dump(): string {
    let text = '';
    for (const db of databases.values()) {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      for (const { name } of tables) {
        text += JSON.stringify(db.prepare(`SELECT * FROM "${String(name)}"`).all());
      }
    }
    return text;
  },
};

// --- SecureStore ---------------------------------------------------------------

export const secure = {
  items: new Map<string, string>(),
  failWrites: false,
  failReads: false,
  /** Writes wait for this. */
  busy: Promise.resolve(),
  /** Reads wait for this. */
  busyReads: Promise.resolve(),
};

/** The languages chosen on the phone, first choice first. */
export const phone = { languages: ['en'] };

// --- App state -------------------------------------------------------------------

type AppStatus = 'active' | 'inactive' | 'background';
export const appState = {
  listeners: new Set<(status: AppStatus) => void>(),
  change(status: AppStatus): void {
    for (const tell of [...appState.listeners]) tell(status);
  },
};

// --- Pictures and sharing ----------------------------------------------------------

export const camera = {
  /** The options of every picture that was asked for. */
  asked: [] as { width?: number; height?: number; format?: string }[],
  /** The picture is being taken until this is done. */
  busy: Promise.resolve(),
  fail: false,
  /** The files on the phone. */
  files: new Set<string>(),
};
export const shareSheet = {
  available: true,
  fail: false,
  /** It is on screen until this is done. */
  open: Promise.resolve(),
  /** What was shared, and whether the file was still there. */
  shared: [] as { uri: string; exists: boolean }[],
};

// --- Network -------------------------------------------------------------------

export interface FakeRequest {
  method: string;
  /** Path and query, without `/v1`. */
  path: string;
  body: unknown;
  token: string | null;
  /** The `x-device` header. */
  device: string | null;
}
type Answer = { status: number; body?: unknown };
type Handler = (request: FakeRequest) => Answer | Promise<Answer>;

export const network = {
  /** By `METHOD /path`, where `*` stands for one segment. The query is not looked at. */
  routes: new Map<string, Handler>(),
  requests: [] as FakeRequest[],
  down: false,
  state: { isConnected: true, isInternetReachable: true } as NetworkState,
  watchers: new Set<() => void>(),
  /** The connection changes while the app is open. */
  change(state: NetworkState): void {
    network.state = state;
    for (const tell of network.watchers) tell();
  },
  on(route: string, handler: Handler | Answer): void {
    network.routes.set(route, typeof handler === 'function' ? handler : () => handler);
  },
  sent: (route: string) => network.requests.filter((r) => matches(route, r)),
};

function matches(route: string, request: FakeRequest): boolean {
  const [method, pattern = ''] = route.split(' ');
  const path = (request.path.split('?')[0] ?? '').split('/');
  const parts = pattern.split('/');
  return (
    method === request.method &&
    parts.length === path.length &&
    parts.every((part, i) => part === '*' || part === path[i])
  );
}

export async function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const headers = init.headers as Record<string, string>;
  const request: FakeRequest = {
    method: init.method ?? 'GET',
    path: url.replace(/^.*?\/v1/, ''),
    body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    token: headers.authorization?.replace('Bearer ', '') ?? null,
    device: headers['x-device'] ?? null,
  };
  network.requests.push(request);
  if (network.down) throw new TypeError('Network request failed');
  const route = [...network.routes.keys()].find((r) => matches(r, request));
  if (!route) throw new Error(`The test has no answer for ${request.method} ${request.path}`);
  const { status, body } = await (network.routes.get(route) as Handler)(request);
  return {
    status,
    ok: status < 300,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as Response;
}

// --- Live scores ---------------------------------------------------------------------

/** One connection for live scores, as `createLiveClient` gives it. */
export interface FakeSocket {
  options: LiveClientOptions;
  /** The site of each match it watches now. */
  watched: Map<string, string>;
  closed: boolean;
  /** The server says something about the connection. */
  status(status: LiveStatus): void;
  /** The server sends a match, asked for or not. */
  send(match: LiveMatch): void;
}

export const live = {
  /** Every connection that was made, the latest last. */
  sockets: [] as FakeSocket[],
  open: () => live.sockets.filter((socket) => !socket.closed),
  /** The connection there is now. */
  socket(): FakeSocket {
    const [only, second] = live.open();
    if (!only || second) throw new Error(`${live.open().length} connections are open`);
    return only;
  },
};

export function fakeLiveClient(options: LiveClientOptions) {
  const socket: FakeSocket = {
    options,
    watched: new Map(),
    closed: false,
    status: (status) => {
      if (!socket.closed) options.onStatus?.(status);
    },
    send: (match) => {
      if (!socket.closed) options.onMatch(match);
    },
  };
  live.sockets.push(socket);
  options.onStatus?.('connecting');
  return {
    watch(slug: string, ids: readonly string[]) {
      for (const id of ids) socket.watched.set(id, slug);
    },
    unwatch(ids: readonly string[]) {
      for (const id of ids) socket.watched.delete(id);
    },
    close() {
      socket.closed = true;
      socket.watched.clear();
    },
  };
}

export function resetFakes(): void {
  live.sockets.length = 0;
  databases.clear();
  disk.broken = null;
  disk.busy = Promise.resolve();
  disk.readMs = 0;
  secure.items.clear();
  secure.failWrites = false;
  secure.failReads = false;
  secure.busy = Promise.resolve();
  secure.busyReads = Promise.resolve();
  phone.languages = ['en'];
  Object.assign(camera, { busy: Promise.resolve(), fail: false });
  camera.asked.length = 0;
  camera.files.clear();
  Object.assign(shareSheet, { available: true, fail: false, open: Promise.resolve() });
  shareSheet.shared.length = 0;
  network.routes.clear();
  network.requests.length = 0;
  network.down = false;
  network.watchers.clear();
  appState.listeners.clear();
  network.state = { isConnected: true, isInternetReachable: true };
}
