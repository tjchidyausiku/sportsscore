import { isMediaKey } from '@ss/core';
import { fail, relay } from '@/lib/relay';

/** Headers passed on from the API; nothing else of its response is. */
const PASSED = ['content-type', 'content-length', 'cache-control', 'x-content-type-options'];

/** Uploaded images on every host, fetched from the API. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const { key } = await params;
  // Checked before it goes into the API URL: `..` would reach other API routes.
  if (!isMediaKey(key)) return fail(404);
  return relay(`/media/${key}`, PASSED, 502);
}
