import { createRequire } from 'node:module';

interface WebSocketLike {
  on(event: string, listener: (data: Buffer) => void): void;
  send(frame: string): void;
  pause(): void;
  resume(): void;
  terminate(): void;
  readyState: number;
}
type WebSocketClass = new (url: string, options: object) => WebSocketLike;

// `ws` is not our dependency; the one Socket.IO's server uses will do.
const socketIo = createRequire(require.resolve('socket.io'));
const engineIo = createRequire(socketIo.resolve('engine.io'));
const WebSocketClient = engineIo('ws') as WebSocketClass;

/** A connection to the live socket that sends and keeps plain Engine.IO frames. */
export function rawLive(port: number, headers: Record<string, string>) {
  const ws = new WebSocketClient(`ws://127.0.0.1:${port}/v1/live/?EIO=4&transport=websocket`, {
    headers,
  });
  const frames: string[] = [];
  let closed = false;
  let calls = 0;
  ws.on('message', (data) => {
    const frame = data.toString();
    if (frame === '2') ws.send('3');
    else frames.push(frame);
  });
  ws.on('error', () => undefined);
  ws.on('close', () => (closed = true));
  return {
    frames,
    closed: () => closed,
    send: (frame: string) => {
      if (ws.readyState === 1) ws.send(frame);
    },
    /** The first frame of a kind: `40` admitted, `44` refused. */
    got: (kind: string) => frames.find((f) => f.startsWith(kind)),
    watch: (slug: string, fixtureIds: string[]) =>
      ws.send(`42${++calls}${JSON.stringify(['watch', { slug, fixtureIds }])}`),
    acks: () => frames.filter((f) => f.startsWith('43')),
    matches: () => frames.filter((f) => f.startsWith('42["match"')).length,
    /** Reads nothing more, and so does not answer either. */
    pause: () => ws.pause(),
    resume: () => ws.resume(),
    destroy: () => ws.terminate(),
  };
}
export type RawLive = ReturnType<typeof rawLive>;
