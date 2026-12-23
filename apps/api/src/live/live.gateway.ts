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
import { LiveViewService, type LiveMatch } from './live-view.service';
import { Paced } from './paced';
import { Slots } from './slots';

export const MAX_PER_PHONE = 3;
export const MAX_PER_ADDRESS = 500;
const MAX_WATCHED = 50;
/** Calls of `watch` a socket may make in a window. */
const WATCH_CALLS = 60;
const WATCH_WINDOW_MS = 60_000;
/** Builds of one match start at least this far apart. */
const BUILD_GAP_MS = 250;
const BUILD_RETRY_MS = 2000;
/** More than 50 ids and the longest slug take. */
const MAX_MESSAGE_BYTES = 8 * 1024;
/** How long a connection over the limit stays, to hear why. */
const REFUSED_CLOSE_MS = 2000;
/** How long shutdown waits for phones to say goodbye. */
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
  /** What it watches, or is about to: at most MAX_WATCHED. */
  wanted?: Set<string>;
  calls?: { count: number; until: number };
}
type LiveServer = Server<DefaultEventsMap, ServerEvents, DefaultEventsMap, SocketData>;
type LiveSocket = Socket<DefaultEventsMap, ServerEvents, DefaultEventsMap, SocketData>;
type Connection = LiveSocket['conn'];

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
})
export class LiveGateway implements OnGatewayInit, OnApplicationBootstrap, OnModuleDestroy {
  @WebSocketServer() readonly server!: LiveServer;

  /** Connections by address and by phone. */
  readonly addresses = new Slots(MAX_PER_ADDRESS);
  private readonly phones = new Slots(MAX_PER_PHONE);

  private readonly log = new Logger(LiveGateway.name);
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
    const connections = this.addresses.holders() as Connection[];
    // Closing the connections, not the sockets: then clients come back by themselves.
    this.server?.engine.close();
    await Promise.all([...this.watched.values()].map((w) => w.builds.stop()));
    this.subscription.close();
    await this.hangUp(connections);
  }

  @SubscribeMessage('watch')
  async watch(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: unknown,
  ): Promise<LiveAck> {
    if (!this.mayCall(socket)) return { error: RATE_LIMITED };
    const asked = watchSchema.safeParse(body);
    if (!asked.success) return { error: INVALID_WATCH };
    const ids = new Set(asked.data.fixtureIds);
    const wanted = (socket.data.wanted ??= new Set());
    if (new Set([...wanted, ...ids]).size > MAX_WATCHED) return { error: TOO_MANY };
    // Before anything is waited for, so that calls at the same time share the limit,
    // and an `unwatch` meanwhile is not forgotten.
    for (const id of ids) wanted.add(id);
    try {
      const site = await publicSiteBySlug(this.prisma, asked.data.slug);
      if (!site) return { error: SITE_NOT_FOUND };
      for (const id of await this.views.visible(site, [...ids])) {
        if (wanted.has(id) && socket.connected) this.join(socket, site.orgId, id);
      }
      return OK;
    } catch (err) {
      this.warn('a match could not be watched', err);
      return { error: UNKNOWN };
    } finally {
      for (const id of ids) if (!socket.rooms.has(roomOf(id))) wanted.delete(id);
    }
  }

  @SubscribeMessage('unwatch')
  unwatch(@ConnectedSocket() socket: LiveSocket, @MessageBody() body: unknown): LiveAck {
    const asked = unwatchSchema.safeParse(body);
    if (!asked.success) return { error: INVALID_WATCH };
    for (const id of asked.data.fixtureIds) {
      socket.data.wanted?.delete(id);
      void socket.leave(roomOf(id));
    }
    return OK;
  }

  private onConnection(conn: Connection): void {
    if (this.closing) {
      conn.close(true);
      return;
    }
    if (!this.addresses.take(clientOf(conn.request, this.config.TRUST_PROXY), conn)) {
      // `admit` tells it why. Just closing would make clients try again at once, for ever.
      const timer = setTimeout(() => conn.close(true), REFUSED_CLOSE_MS);
      conn.once('close', () => clearTimeout(timer));
      return;
    }
    conn.once('close', () => {
      this.addresses.release(conn);
      this.phones.release(conn);
    });
  }

  /** Why the socket may not come in, or null. */
  private async admit(socket: LiveSocket): Promise<string | null> {
    if (!this.addresses.has(socket.conn)) return RATE_LIMITED;
    const credential: unknown =
      socket.handshake.auth['x-device'] ?? socket.handshake.headers['x-device'];
    // A phone that cannot be checked is just an address, as in RateLimitGuard.
    const phone = await this.devices.verify(credential).catch(() => null);
    // Gone meanwhile: nothing would give its place back.
    if (socket.conn.readyState !== 'open') return UNKNOWN;
    return phone === null || this.phones.take(phone, socket.conn) ? null : RATE_LIMITED;
  }

  private mayCall({ data }: LiveSocket): boolean {
    const now = Date.now();
    if (!data.calls || data.calls.until <= now) {
      data.calls = { count: 0, until: now + WATCH_WINDOW_MS };
    }
    data.calls.count += 1;
    return data.calls.count <= WATCH_CALLS;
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
      throw err;
    }
    if (view === null || this.closing) return;
    const to = changed ? room : [...joined].filter((s) => s.rooms.has(room)).map((s) => s.id);
    // Encoded once, however many get it. An empty list would mean everybody.
    if (to.length > 0) this.server.to(to).emit('match', view);
  }

  /** A phone without a signal does not answer the close: it must not hold up shutdown. */
  private async hangUp(connections: readonly Connection[]): Promise<void> {
    const open = () => connections.map((c) => c.request.socket).filter((s) => !s.destroyed);
    const deadline = Date.now() + CLOSE_GRACE_MS;
    while (open().length > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    for (const socket of open()) socket.destroy();
  }

  /** Once a minute. Only the kind of error: its message could quote what was sent. */
  private warn(what: string, err: unknown): void {
    const now = Date.now();
    if (now - this.warnedAt < WARN_EVERY_MS) return;
    this.warnedAt = now;
    this.log.warn(`${what}: ${err instanceof Error ? err.name : typeof err}`);
  }
}
