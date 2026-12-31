/** Minimal fetch surface the client needs (keeps the package free of DOM typings). */
export interface FetchResponseLike {
  status: number;
  ok: boolean;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  cache?: 'no-store';
  credentials?: 'omit';
}
export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponseLike>;

/**
 * A failed API call. `message` is an i18n key (e.g. `auth.invalidCredentials`).
 * `details` holds what came with it: the validation messages of a 400, or the
 * extra fields of a keyed error (`equations.invalid` adds `column`, `position`
 * and `code`). It is never set on a 5xx. `retryAfter`: how many seconds to wait
 * before asking again, when the server says so.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly details?: unknown;
  readonly retryAfter?: number;

  constructor(status: number, message: string, details?: unknown, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

export const NETWORK_ERROR = 'errors.network';
const UNKNOWN_ERROR = 'errors.unknown';
const VALIDATION_ERROR = 'errors.validation';

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Shape of an i18n key such as `orgs.slugTaken`: lowercase namespace, dot-separated words. */
const I18N_KEY = /^[a-z]+(\.[A-Za-z]+)+$/;

/** Fields of an error body besides the framework's own (`message`, `statusCode`, `error`). */
function extraFields(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key !== 'message' && key !== 'statusCode' && key !== 'error') extra[key] = value;
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

/**
 * Only i18n keys from a 4xx reach callers as `message`. Server errors (5xx)
 * and raw framework messages ("Internal server error", "Cannot POST /x")
 * become generic keys, so they are never shown to users verbatim.
 */
function toApiError(status: number, body: unknown, retryAfter?: number): ApiError {
  if (status >= 500) return new ApiError(status, UNKNOWN_ERROR);
  const message = (body as { message?: unknown } | undefined)?.message;
  if (typeof message === 'string' && I18N_KEY.test(message)) {
    return new ApiError(status, message, extraFields(body), retryAfter);
  }
  if (Array.isArray(message)) return new ApiError(status, VALIDATION_ERROR, message);
  if (typeof message === 'string' && message.length > 0) {
    return new ApiError(status, VALIDATION_ERROR);
  }
  return new ApiError(status, UNKNOWN_ERROR);
}

/** Only seconds, which is what our API sends; the header may also hold a date. */
function secondsToWait(res: FetchResponseLike): number | undefined {
  const header = res.headers?.get('retry-after') ?? '';
  return /^\d{1,6}$/.test(header) ? Number(header) : undefined;
}

/** The `/v1` root of the API at `baseUrl`. */
export function apiBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '') + '/v1';
}

/** The given fetch, or the platform's. */
export function resolveFetch(fetch: FetchLike | undefined): FetchLike {
  const found = fetch ?? (globalThis as { fetch?: FetchLike }).fetch?.bind(globalThis);
  if (!found) throw new Error('No fetch implementation available');
  return found;
}

/** One path segment. */
export const seg = encodeURIComponent;

/** `?a=1&b=2` from the defined values (order kept), or '' when there are none. */
export function qs(params: object = {}): string {
  const parts = Object.entries(params as Record<string, string | number | boolean | undefined>)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${seg(k)}=${seg(String(v))}`);
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/** The JSON body of a successful response; any other becomes an ApiError. */
export async function readJson<T>(res: FetchResponseLike): Promise<T> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    // Connection dropped while reading the body.
    throw new ApiError(0, NETWORK_ERROR);
  }
  const body = parseBody(text);
  if (!res.ok) throw toApiError(res.status, body, secondsToWait(res));
  return body as T;
}
