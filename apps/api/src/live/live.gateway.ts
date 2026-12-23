import { Inject, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayInit,
} from '@nestjs/websockets';
import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import { z } from 'zod';
import { CONFIG, type AppConfig } from '../config';
import { DeviceAuth } from '../devices/device-auth';
import { PrismaService } from '../prisma.service';
import { publicSiteBySlug } from '../public/public-site.guard';
import { clientOf, RATE_LIMITED } from '../public/rate-limit.guard';
import { LiveSubscription } from './live-subscription';
import {
  MAX_COUNTED,
  MAX_MESSAGE_BYTES,
  MAX_PENDING_PER_ADDRESS,
  MAX_PER_ADDRESS,
  MAX_PER_PHONE,
  MAX_PHONES_PER_ADDRESS,
  MAX_QUEUED_BYTES,
  MAX_UNREAD_BYTES,
  MAX_UNREAD_MESSAGES,
  MAX_WATCHED,
  PHONE_WATCHES_PER_ADDRESS,
  PING_TIMEOUT_MS,
  STALLED_MS,
  WATCH_WINDOW_MS,
  WATCHES_PER_ADDRESS,
  WATCHES_PER_CONNECTION,
  WATCHES_PER_PHONE,
} from './limits';
import { LiveViewService, type LiveMatch } from './live-view.service';
import { Paced } from './paced';
import { Slots } from './slots';
import { Windows } from './windows';

/** Builds of one match start at least this far apart. */
const BUILD_GAP_MS = 250;
const BUILD_RETRY_MS = 2000;
/** How long a closed connection may take to say goodbye. */
const CLOSE_GRACE_MS = 500;
const WARN_EVERY_MS = 60_000;

const SITE_NOT_FOUND = 'sites.notFound';
const INVALID_WATCH = 'fixtures.invalidWatch';
const TOO_MANY = 'fixtures.tooManyWatched';
const UNKNOWN = 'errors.unknown';

const unwatchSchema = z.object({ fixtureIds: z.array(z.string()) });
const watchSchema = unwatchSchema.extend({ slug: z.string() });

export type LiveAck = { ok: true } | { error: string };
const OK: LiveAck = { ok: true };

interface ServerEvents {
  match: (match: LiveMatch) => void;
}
interface SocketData {
  /** What it watches, or is about to: at most MAX_WATCHED. With the calls that still ask for it. */
  wanted?: Map<string, Set<symbol>>;
}
type LiveServer = Server<DefaultEventsMap, ServerEvents, DefaultEventsMap, SocketData>;
type LiveSocket = Socket<DefaultEventsMap, ServerEvents, DefaultEventsMap, SocketData>;
type Connection = LiveSocket['conn'];

/** Who is at the other end of a connection. */
interface Client {
  address: string;
  /** Null while it has not said, and for whoever is no verified phone. */
  phone: string | null;
  /** The one socket it may ever have, from the moment it asks for it. */
  socket: LiveSocket | null;
  watchCalls: Windows;
  /** Matches it still needs, for which its queue had no room. They have their turn in this order. */
  waiting: Set<string>;
  /** The first of those, while it is being built for it. */
  fetching: string | null;
}

/** What waits to be sent: with Engine.IO, and with the websocket below it. */
interface Queues {
  writeBuffer: readonly { data?: { length: number } }[];
  transport: { socket?: { bufferedAmount: number } };
}
function queuedBytes(conn: Connection): number {
  const { writeBuffer, transport } = conn as unknown as Queues;
  return writeBuffer.reduce(
    (sum, { data }) => sum + (data?.length ?? 0),
    transport.socket?.bufferedAmount ?? 0,
  );
}

/** A match somebody in this process watches. */
interface Watched {
  orgId: string;
  /** Sockets that watch it since the last build began, and got nothing yet. */
  joined: Set<LiveSocket>;
  /** It changed since the last build began, so everybody gets the next one. */
  changed: boolean;
  builds: Paced;
}

const roomPrefix = 'match:';
const roomOf = (fixtureId: string): string => roomPrefix + fixtureId;

/**
 * Live matches over Socket.IO: public data for anyone, like /v1/public. No cookie
 * or user token has a meaning here; a phone may say which one it is, to be counted
 * by itself. Limits are counted per process.
 */
@WebSocketGateway({
  path: '/v1/live',
  transports: ['websocket'],
  // As for /v1/public: any website, never with credentials.
  cors: { origin: '*', methods: 'GET' },
  serveClient: false,
  maxHttpBufferSize: MAX_MESSAGE_BYTES,
  connectTimeout: 10_000,
  pingTimeout: PING_TIMEOUT_MS,
})
export class LiveGateway implements OnGatewayInit, OnApplicationBootstrap, OnModuleDestroy {
  @WebSocketServer() readonly server!: LiveServer;

  /** Connections by address: not admitted yet, of phones, and all others. */
  readonly pending = new Slots(MAX_PENDING_PER_ADDRESS);
  readonly phoneAddresses = new Slots(MAX_PHONES_PER_ADDRESS);
  readonly addresses = new Slots(MAX_PER_ADDRESS);
  /** Connections by phone. */
  readonly phones = new Slots(MAX_PER_PHONE);

  private readonly log = new Logger(LiveGateway.name);
  /** Every open connection. */
  private readonly clients = new Map<Connection, Client>();
  /** `watch` calls by phone and by address, which outlive connections. */
  private readonly watchCalls = new Windows(WATCH_WINDOW_MS, MAX_COUNTED);
  private readonly watched = new Map<string, Watched>();
  private readonly subscription: LiveSubscription;
  private closing = false;
  private warnedAt = -Infinity;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly devices: DeviceAuth,
    private readonly views: LiveViewService,
  ) {
    this.subscription = new LiveSubscription(
      config,
      (change) => this.onChange(change.fixtureId),
      () => this.refreshAll(),
    );
  }

  afterInit(server: LiveServer): void {
    server.engine.on('connection', (conn: Connection) => this.onConnection(conn));
    server.use((socket, next) => {
      void this.admit(socket).then((error) => next(error === null ? undefined : new Error(error)));
    });
    // The last watcher of a match left. The next run sees that, and forgets the match.
    server.of('/').adapter.on('delete-room', (room: string) => {
      if (room.startsWith(roomPrefix))
        this.watched.get(room.slice(roomPrefix.length))?.builds.request();
    });
  }

  onApplicationBootstrap(): void {
    this.subscription.open();
  }

  /** The sockets first, then what feeds them. Redis and the database close after this. */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    // Closing the connections, not the sockets: then clients come back by themselves.
    this.server?.engine.close();
    await Promise.all([...this.watched.values()].map((w) => w.builds.stop()));
    this.subscription.close();
  }

  @SubscribeMessage('watch')
  async watch(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: unknown,
  ): Promise<LiveAck> {
    if (!this.mayWatch(socket.conn)) return { error: RATE_LIMITED };
    const asked = watchSchema.safeParse(body);
    if (!asked.success) return { error: INVALID_WATCH };
    const ids = new Set(asked.data.fixtureIds);
    const wanted = (socket.data.wanted ??= new Map<string, Set<symbol>>());
    if (new Set([...wanted.keys(), ...ids]).size > MAX_WATCHED) return { error: TOO_MANY };
    // Before anything is waited for, so that calls at the same time share the limit,
    // and an `unwatch` meanwhile is not forgotten.
    const call = Symbol('watch');
    for (const id of ids) wanted.set(id, (wanted.get(id) ?? new Set()).add(call));
    try {
      const site = await publicSiteBySlug(this.prisma, asked.data.slug);
      if (!site) return { error: SITE_NOT_FOUND };
      for (const id of await this.views.visible(site, [...ids])) {
        if (wanted.get(id)?.has(call) && socket.connected) this.join(socket, site.orgId, id);
      }
      return OK;
    } catch (err) {
      this.warn('a match could not be watched', err);
      return { error: UNKNOWN };
    } finally {
      for (const id of ids) {
        const calls = wanted.get(id);
        // Another call may still ask for it, also one made after an `unwatch`.
        if (calls?.delete(call) && calls.size === 0 && !socket.rooms.has(roomOf(id))) {
          wanted.delete(id);
        }
      }
    }
  }

  @SubscribeMessage('unwatch')
  unwatch(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): LiveAck {
    const asked = unwatchSchema.safeParse(body);
    if (!asked.success) return { error: INVALID_WATCH };
    for (const id of asked.data.fixtureIds) {
      socket.data.wanted?.delete(id);
      this.clients.get(socket.conn)?.waiting.delete(id);
      void socket.leave(roomOf(id));
    }
    return OK;
  }

  private onConnection(conn: Connection): void {
    const address = clientOf(conn.request, this.config.TRUST_PROXY);
    if (this.closing || !this.pending.take(address, conn)) {
      this.cut(conn);
      return;
    }
    const watchCalls = new Windows(WATCH_WINDOW_MS, 1);
    this.clients.set(conn, {
      address,
      phone: null,
      socket: null,
      watchCalls,
      waiting: new Set(),
      fetching: null,
    });
    conn.on('packet', () => this.cutIfUnread(conn));
    // Engine.IO hands over all that waits (`flush`), and more only once that is gone (`ready`).
    let stalled: NodeJS.Timeout | undefined;
    conn.on('flush', () => {
      clearTimeout(stalled);
      stalled = setTimeout(() => this.cut(conn), STALLED_MS);
    });
    conn.transport.on('ready', () => {
      // Engine.IO heard it first, and may have handed over the next.
      if (!conn.transport.writable) return;
      clearTimeout(stalled);
      this.catchUp(conn);
    });
    const tcp = conn.request.socket;
    conn.once('close', () => {
      clearTimeout(stalled);
      this.clients.delete(conn);
      for (const slots of [this.pending, this.phoneAddresses, this.addresses, this.phones]) {
        slots.release(conn);
      }
      // A phone without a signal does not say goodbye: it must not stay, or hold up shutdown.
      setTimeout(() => tcp.destroy(), CLOSE_GRACE_MS).unref();
    });
  }

  /** Why the socket may not come in, or null. */
  private async admit(socket: LiveSocket): Promise<string | null> {
    const { conn } = socket;
    const client = this.clients.get(conn);
    if (!client || client.socket) {
      // Socket.IO would open one socket for each time it is asked.
      this.cut(conn);
      return UNKNOWN;
    }
    client.socket = socket;
    const credential: unknown =
      socket.handshake.auth['x-device'] ?? socket.handshake.headers['x-device'];
    // A phone that cannot be checked is just an address, as in RateLimitGuard.
    const phone = await this.devices.verify(credential).catch(() => null);
    // Gone meanwhile: nothing would give its place back.
    if (conn.readyState !== 'open') return UNKNOWN;
    const places = phone === null ? this.addresses : this.phoneAddresses;
    if (!places.take(client.address, conn)) {
      // Once it has been told. It keeps its pending place until it is gone.
      setImmediate(() => conn.close());
      return RATE_LIMITED;
    }
    if (phone !== null) {
      client.phone = phone;
      while (!this.phones.take(phone, conn)) this.replace(this.phones.oldest(phone) as Connection);
    }
    this.pending.release(conn);
    return null;
  }

  /**
   * Ends a phone's oldest connection for a new one. On a bad signal the old ones are
   * dead long before we can notice; refusing the new one would shut the phone out.
   */
  private replace(oldest: Connection): void {
    // If it is alive after all, this makes it wait before it comes back.
    this.clients.get(oldest)?.socket?.disconnect();
    this.phones.release(oldest);
    // Once that has gone out, if it does soon.
    oldest.close();
    setTimeout(() => this.cut(oldest), CLOSE_GRACE_MS).unref();
  }

  private cut(conn: Connection): void {
    conn.close(true);
    conn.request.socket.destroy();
  }

  /** Ends a connection that keeps asking and does not read the answers. */
  private cutIfUnread(conn: Connection): void {
    const { writeBuffer } = conn as unknown as Queues;
    if (writeBuffer.length > MAX_UNREAD_MESSAGES || queuedBytes(conn) > MAX_UNREAD_BYTES) {
      this.cut(conn);
    }
  }

  /** Counts a call of `watch`: for the connection, then for whoever is behind it. */
  private mayWatch(conn: Connection): boolean {
    const client = this.clients.get(conn);
    if (!client?.watchCalls.hit('', WATCHES_PER_CONNECTION)) return false;
    const { phone, address } = client;
    if (phone === null) return this.watchCalls.hit(`address:${address}`, WATCHES_PER_ADDRESS);
    return (
      this.watchCalls.hit(`phone:${phone}`, WATCHES_PER_PHONE) &&
      this.watchCalls.hit(`phones:${address}`, PHONE_WATCHES_PER_ADDRESS)
    );
  }

  private join(socket: LiveSocket, orgId: string, fixtureId: string): void {
    void socket.join(roomOf(fixtureId));
    let match = this.watched.get(fixtureId);
    if (!match) {
      const added: Watched = {
        orgId,
        joined: new Set(),
        changed: false,
        builds: new Paced(() => this.send(fixtureId, added), BUILD_GAP_MS, BUILD_RETRY_MS),
      };
      match = added;
      this.watched.set(fixtureId, match);
    }
    match.joined.add(socket);
    match.builds.request();
  }

  private onChange(fixtureId: string): void {
    const match = this.watched.get(fixtureId);
    if (!match) return;
    match.changed = true;
    match.builds.request();
  }

  private refreshAll(): void {
    for (const fixtureId of this.watched.keys()) this.onChange(fixtureId);
  }

  /** Builds the match once and sends it to all who watch it, or only to those who just came. */
  private async send(fixtureId: string, match: Watched): Promise<void> {
    const room = roomOf(fixtureId);
    if (!this.server.of('/').adapter.rooms.has(room)) {
      this.watched.delete(fixtureId);
      this.fetched(fixtureId, match.joined, true);
      return;
    }
    const { joined, changed } = match;
    match.joined = new Set();
    match.changed = false;
    let view: LiveMatch | null;
    try {
      view = await this.views.build(match.orgId, fixtureId);
    } catch (err) {
      this.warn('a live match could not be read', err);
      for (const socket of joined) match.joined.add(socket);
      match.changed ||= changed;
      // It comes with the next attempt. Meanwhile they can have others.
      this.fetched(fixtureId, joined, true);
      throw err;
    }
    if (view !== null && !this.closing) {
      this.deliver(view, changed ? this.watchersOf(room) : [...joined]);
    }
    this.fetched(fixtureId, joined, view === null);
  }

  private watchersOf(room: string): LiveSocket[] {
    const { adapter, sockets } = this.server.of('/');
    return [...(adapter.rooms.get(room) ?? [])].flatMap((id) => sockets.get(id) ?? []);
  }

  /** Sends the match to those whose queue has room. For the others it is noted. */
  private deliver(view: LiveMatch, watchers: readonly LiveSocket[]): void {
    const { id } = view.fixture;
    let size: number | undefined;
    const to: string[] = [];
    for (const socket of watchers) {
      const client = this.clients.get(socket.conn);
      if (!client || !socket.rooms.has(roomOf(id))) continue;
      // While others wait, it is their turn. One that waits already keeps its place.
      if (client.waiting.size > 0 && client.fetching !== id) {
        client.waiting.add(id);
        continue;
      }
      const queued = queuedBytes(socket.conn);
      if (queued === 0 || queued + (size ??= JSON.stringify(view).length) <= MAX_QUEUED_BYTES) {
        client.waiting.delete(id);
        to.push(socket.id);
      } else {
        client.waiting.add(id);
      }
    }
    // Encoded once, however many get it. An empty list would mean everybody.
    if (to.length > 0) this.server.to(to).emit('match', view);
  }

  /** Has the next match built that a client waits for, once its queue is empty. */
  private catchUp(conn: Connection): void {
    const client = this.clients.get(conn);
    if (!client?.socket || client.fetching !== null || queuedBytes(conn) > 0) return;
    const [id] = client.waiting;
    const match = id === undefined ? undefined : this.watched.get(id);
    // It watches all it waits for, so there is one.
    if (id === undefined || !match) return;
    client.fetching = id;
    // As if it had just joined: built anew, together with whoever else needs it.
    match.joined.add(client.socket);
    match.builds.request();
  }

  /** A build for these sockets is over. `drop` when there is nothing to wait for. */
  private fetched(fixtureId: string, sockets: Iterable<LiveSocket>, drop: boolean): void {
    for (const { conn } of sockets) {
      const client = this.clients.get(conn);
      if (client?.fetching !== fixtureId) continue;
      client.fetching = null;
      if (drop) client.waiting.delete(fixtureId);
      this.catchUp(conn);
    }
  }

  /** Once a minute. Only the kind of error: its message could quote what was sent. */
  private warn(what: string, err: unknown): void {
    const now = Date.now();
    if (now - this.warnedAt < WARN_EVERY_MS) return;
    this.warnedAt = now;
    this.log.warn(`${what}: ${err instanceof Error ? err.name : typeof err}`);
  }
}
