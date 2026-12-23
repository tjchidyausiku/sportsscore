import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The connection is faked here; the API's live.e2e-spec.ts runs this client against a real server. */
const fake = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;
  const handlers = new Map<string, Handler>();
  const socket = {
    connected: false,
    active: true,
    id: '',
    sent: [] as { event: string; body: unknown; ack?: Handler }[],
    connect: vi.fn(),
    disconnect: vi.fn(() => (socket.connected = false)),
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    timeout: () => socket,
    emit: (event: string, body: unknown, ack?: Handler) => socket.sent.push({ event, body, ack }),
  };
  return {
    socket,
    io: vi.fn((..._args: unknown[]) => socket),
    fire: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args),
  };
});
vi.mock('socket.io-client', () => ({ io: fake.io }));

import type { LiveMatch, LiveStatus } from '../src';
import { createLiveClient, MAX_WATCHED_MATCHES } from '../src/live';

const { socket, fire } = fake;
let connections = 0;
function connect(): void {
  socket.connected = true;
  socket.active = true;
  socket.id = `s${++connections}`;
  fire('connect');
}
function lose(reason = 'transport close', active = true): void {
  socket.connected = false;
  socket.active = active;
  fire('disconnect', reason);
}
const asked = () => socket.sent.splice(0).map(({ event, body }) => [event, body]);
const watchOf = (slug: string, fixtureIds: string[]) => ['watch', { slug, fixtureIds }];
const match = (id: string) => ({ slug: 'a', fixture: { id } }) as LiveMatch;

it('the main entry does not load the socket library', async () => {
  expect(await import('../src')).not.toHaveProperty('createLiveClient');
  expect(readFileSync(resolve(__dirname, '../src/index.ts'), 'utf8')).not.toMatch(
    /^export (\*|\{).*live/m,
  );
});

describe('createLiveClient', () => {
  let got: string[];
  let statuses: LiveStatus[];
  const make = (more: object = {}) =>
    createLiveClient({
      baseUrl: 'http://api.test/',
      onMatch: (m) => got.push(m.fixture.id),
      onStatus: (s) => statuses.push(s),
      ...more,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    got = [];
    statuses = [];
    socket.connected = false;
    socket.active = true;
    socket.sent = [];
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['http://api.test', 'http://api.test', '/v1/live'],
    ['https://example.com:8443/api/', 'https://example.com:8443', '/api/v1/live'],
  ])('connects to %s over a websocket', (baseUrl, origin, path) => {
    make({ baseUrl });
    expect(fake.io).toHaveBeenCalledWith(
      origin,
      expect.objectContaining({ path, transports: ['websocket'] }),
    );
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it('asks for the credential on every connection', async () => {
    const credentials = ['one.1', null, 'two.2'];
    make({ deviceCredential: () => credentials.shift() });
    const { auth } = fake.io.mock.calls[0]![1] as { auth: (send: (data: object) => void) => void };
    const next = () => new Promise((resolve) => auth(resolve));
    expect(await next()).toEqual({ 'x-device': 'one.1' });
    expect(await next()).toEqual({});
    expect(await next()).toEqual({ 'x-device': 'two.2' });
  });

  it('keeps what was asked before it connected, and asks again after every reconnect', () => {
    const client = make();
    client.watch('a', ['1', '2', '2']);
    client.watch('b', ['3', '4']);
    client.unwatch(['2']);
    expect(asked()).toEqual([]);
    const all = [watchOf('a', ['1']), watchOf('b', ['3', '4'])];
    connect();
    expect(asked()).toEqual(all);
    lose();
    client.unwatch(['4']);
    client.watch('a', ['5']);
    expect(asked()).toEqual([]);
    connect();
    expect(asked()).toEqual([watchOf('a', ['1', '5']), watchOf('b', ['3'])]);
  });

  it('asks at once while connected', () => {
    const client = make();
    connect();
    client.watch('a', ['1']);
    client.unwatch(['1', 'other']);
    client.unwatch(['1']);
    client.watch('a', []);
    expect(asked()).toEqual([watchOf('a', ['1']), ['unwatch', { fixtureIds: ['1'] }]]);
  });

  it('passes on only matches that are still watched', () => {
    const client = make();
    client.watch('a', ['1']);
    connect();
    fire('match', match('1'));
    fire('match', match('2'));
    client.unwatch(['1']);
    fire('match', match('1'));
    expect(got).toEqual(['1']);
  });

  it('never asks for more than the API allows', () => {
    const client = make();
    connect();
    const ids = Array.from({ length: MAX_WATCHED_MATCHES + 3 }, (_, i) => `m${i}`);
    client.watch('a', ids);
    client.watch('a', ['one more']);
    expect(asked()).toEqual([watchOf('a', ids.slice(0, MAX_WATCHED_MATCHES))]);
  });

  it('tells its status, each once', () => {
    make();
    fire('connect_error', new Error('no network'));
    fire('connect_error', new Error('no network'));
    connect();
    lose();
    connect();
    expect(statuses).toEqual(['connecting', 'offline', 'online', 'connecting', 'online']);
  });

  it('comes back by itself when the server refused or ended it', () => {
    make();
    socket.active = false;
    fire('connect_error', new Error('rate.limited'));
    expect(socket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(socket.connect).toHaveBeenCalledTimes(2);
    connect();
    lose('io server disconnect', false);
    vi.advanceTimersByTime(30_000);
    expect(socket.connect).toHaveBeenCalledTimes(3);
  });

  it('asks again after an answer that may change, but not after a final one', () => {
    const client = make();
    connect();
    client.watch('a', ['1', '2']);
    client.watch('b', ['3']);
    const [first, second] = socket.sent.splice(0);
    first!.ack!(null, { error: 'rate.limited' });
    second!.ack!(null, { error: 'sites.notFound' });
    client.unwatch(['2']);
    socket.sent = [];
    vi.advanceTimersByTime(30_000);
    const [again] = socket.sent;
    expect(asked()).toEqual([watchOf('a', ['1'])]);
    again!.ack!(new Error('timeout'));
    vi.advanceTimersByTime(30_000);
    expect(asked()).toEqual([watchOf('a', ['1'])]);
    // A new connection asks for everything itself.
    again!.ack!(new Error('timeout'));
    lose();
    connect();
    asked();
    vi.advanceTimersByTime(30_000);
    expect(asked()).toEqual([]);
  });

  it('is silent after close', () => {
    const client = make();
    client.watch('a', ['1']);
    connect();
    socket.active = false;
    fire('disconnect', 'io server disconnect');
    statuses = [];
    client.close();
    expect(socket.disconnect).toHaveBeenCalled();
    fire('match', match('1'));
    fire('disconnect', 'io client disconnect');
    client.watch('a', ['2']);
    vi.advanceTimersByTime(60_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    expect([got, statuses]).toEqual([[], []]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
