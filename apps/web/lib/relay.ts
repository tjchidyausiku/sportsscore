import 'server-only';
import { apiUrl, internalApiHeaders } from './env';
import { sharedCache } from './shared-cache';

/** For the whole answer: they are small, and the API is close by. */
const TIMEOUT_MS = 5000;

export function fail(status: number): Response {
  return new Response(null, { status, headers: { 'cache-control': 'no-store' } });
}

interface File {
  /** 200, or what to answer instead of the file. */
  status: number;
  headers: [string, string][];
  bytes: ArrayBuffer | null;
}

async function load(path: string, passed: readonly string[], unavailable: number): Promise<File> {
  const none = (status: number): File => ({ status, headers: [], bytes: null });
  let upstream: Response;
  let bytes: ArrayBuffer;
  try {
    upstream = await fetch(`${apiUrl()}/v1/public${path}`, {
      cache: 'no-store',
      headers: internalApiHeaders(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Read here, not streamed: the timeout must not cut off a visitor on a slow line.
    bytes = await upstream.arrayBuffer();
  } catch {
    return none(unavailable);
  }
  if (!upstream.ok) return none(upstream.status === 404 ? 404 : unavailable);
  const headers = passed.flatMap((name): [string, string][] => {
    const value = upstream.headers.get(name);
    return value === null ? [] : [[name, value]];
  });
  return { status: 200, headers, bytes };
}

const respond = ({ status, headers, bytes }: File): Response =>
  bytes ? new Response(bytes, { headers }) : fail(status);

/**
 * Passes on a file of the public API, with only the headers named in `passed`. A
 * 404 stays one; any other failure becomes `unavailable`.
 */
export async function relay(
  path: string,
  passed: readonly string[],
  unavailable: number,
): Promise<Response> {
  return respond(await load(path, passed, unavailable));
}

const files = sharedCache<File>('files', 50, (file) => file.bytes !== null);

/**
 * The same for a file that costs the API much and can change: kept like its other
 * answers. `Age` stops whoever keeps the response from counting its time again.
 */
export async function relayCached(
  path: string,
  passed: readonly string[],
  unavailable: number,
): Promise<Response> {
  const { value, age } = await files(path, () => load(path, passed, unavailable));
  const res = respond(value);
  if (res.ok) res.headers.set('age', String(age));
  return res;
}
