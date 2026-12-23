import 'server-only';
import { ApiError } from '@ss/sdk';
import { NextResponse, type NextRequest } from 'next/server';
import { webOrigin } from './env';

/**
 * CSRF defence for POST route handlers: cookies are SameSite=Lax, and the
 * `Origin` header must equal WEB_ORIGIN. Browsers always send Origin on
 * cross-origin and same-origin fetch/form POSTs; a missing Origin is refused.
 * (Server Actions get the equivalent Origin/Host check from Next itself.)
 */
export function isTrustedOrigin(req: NextRequest): boolean {
  return req.headers.get('origin') === webOrigin();
}

export function forbiddenOrigin(): NextResponse {
  return NextResponse.json({ error: 'errors.forbiddenOrigin' }, { status: 403 });
}

/** Reads a JSON object body, or null when it isn't one. */
export async function readJson(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await req.json();
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Maps a thrown error to `{ error: <i18n key> }` with the API's status. */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof ApiError) {
    const status = err.status === 0 ? 502 : err.status;
    return NextResponse.json({ error: err.message }, { status });
  }
  console.error(err);
  return NextResponse.json({ error: 'errors.unknown' }, { status: 500 });
}

export function noStore(res: NextResponse): NextResponse {
  res.headers.set('cache-control', 'no-store');
  return res;
}
