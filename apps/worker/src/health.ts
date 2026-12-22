import { createServer, type Server } from 'node:http';
import type Redis from 'ioredis';

/** The longest a health check waits for Redis to answer a PING. */
export const REDIS_PING_DEADLINE_MS = 1000;

/**
 * True when Redis answers a PING within `ms`. A connection that is not ready is
 * reported down at once, and a ready one that goes quiet is given up on after
 * `ms`: the connection waits for Redis forever (BullMQ needs
 * `maxRetriesPerRequest: null`), so the wait must be bounded here.
 */
export async function redisReachable(
  redis: Redis,
  ms: number = REDIS_PING_DEADLINE_MS,
): Promise<boolean> {
  if (redis.status !== 'ready') return false;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const ping = redis.ping().then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([ping, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** GET /health: 200 {status:'ok', redis:'up'}, or 503 {status:'error', redis:'down'}. */
export function createHealthServer(check: () => Promise<boolean>): Server {
  return createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || path !== '/health') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"status":"notFound"}');
      return;
    }
    check().then(
      (up) => {
        res
          .writeHead(up ? 200 : 503, { 'content-type': 'application/json' })
          .end(
            JSON.stringify(up ? { status: 'ok', redis: 'up' } : { status: 'error', redis: 'down' }),
          );
      },
      () => {
        res
          .writeHead(503, { 'content-type': 'application/json' })
          .end('{"status":"error","redis":"down"}');
      },
    );
  });
}
