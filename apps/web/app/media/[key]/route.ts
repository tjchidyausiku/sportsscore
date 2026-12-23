import { isMediaKey } from '@ss/core';
import { apiUrl, internalApiHeaders } from '@/lib/env';

/** Headers passed on from the API; nothing else of its response is. */
const PASSED = ['content-type', 'content-length', 'cache-control', 'x-content-type-options'];

/** For the whole image: they are small, and the API is close by. */
const TIMEOUT_MS = 5000;

function fail(status: number): Response {
  return new Response(null, { status, headers: { 'cache-control': 'no-store' } });
}

/** Uploaded images on every host, fetched from the API. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const { key } = await params;
  // Checked before it goes into the API URL: `..` would reach other API routes.
  if (!isMediaKey(key)) return fail(404);
  let upstream: Response;
  let bytes: ArrayBuffer;
  try {
    upstream = await fetch(`${apiUrl()}/v1/public/media/${key}`, {
      cache: 'no-store',
      headers: internalApiHeaders(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Read here, not streamed: the timeout must not cut off a visitor on a slow line.
    bytes = await upstream.arrayBuffer();
  } catch {
    return fail(502);
  }
  if (!upstream.ok) return fail(upstream.status === 404 ? 404 : 502);
  const headers = new Headers();
  for (const name of PASSED) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(bytes, { headers });
}
