import type {
  AcceptInvitationResult,
  AuthResult,
  CreateInvitationInput,
  CreateOrgInput,
  Invitation,
  LoginInput,
  Me,
  Org,
  OrgWithRoles,
  RegisterInput,
  TokenPair,
} from './types';

/** Minimal fetch surface the client needs (keeps the package free of DOM typings). */
export interface FetchResponseLike {
  status: number;
  ok: boolean;
  text(): Promise<string>;
}
export interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  cache?: 'no-store';
}
export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponseLike>;

/** A failed API call. `message` is an i18n key (e.g. `auth.invalidCredentials`). */
export class ApiError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export type MaybePromise<T> = T | Promise<T>;

export interface ApiClientOptions {
  /** API origin, e.g. `http://localhost:4000`; the `/v1` prefix is added here. */
  baseUrl: string;
  getAccessToken: () => MaybePromise<string | null | undefined>;
  /**
   * Called once after a 401 on an authenticated request. Resolve the new access
   * token, or null when the session can't be refreshed. Calls are single-flight
   * per client: concurrent 401s for the same token share one refresh.
   * Throwing an `ApiError` (e.g. the API is unreachable) surfaces that error
   * instead of the 401; any other throw counts as "can't refresh". A rejected
   * refresh is not remembered, so a later 401 may try again.
   */
  onRefresh?: () => Promise<string | null | undefined>;
  fetch?: FetchLike;
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Send the bearer token and refresh on 401. False for credential endpoints. */
  authed?: boolean;
}

const NETWORK_ERROR = 'errors.network';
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

/**
 * Only i18n keys from a 4xx reach callers as `message`. Server errors (5xx)
 * and raw framework messages ("Internal server error", "Cannot POST /x")
 * become generic keys, so they are never shown to users verbatim.
 */
function toApiError(status: number, body: unknown): ApiError {
  if (status >= 500) return new ApiError(status, UNKNOWN_ERROR);
  const message = (body as { message?: unknown } | undefined)?.message;
  if (typeof message === 'string' && I18N_KEY.test(message)) return new ApiError(status, message);
  if (Array.isArray(message)) return new ApiError(status, VALIDATION_ERROR, message);
  if (typeof message === 'string' && message.length > 0) {
    return new ApiError(status, VALIDATION_ERROR);
  }
  return new ApiError(status, UNKNOWN_ERROR);
}

export function createApiClient(options: ApiClientOptions) {
  const base = options.baseUrl.replace(/\/+$/, '') + '/v1';
  const doFetch: FetchLike | undefined =
    options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch?.bind(globalThis);
  if (!doFetch) throw new Error('No fetch implementation available');

  /** The in-flight (or settled) refresh for the access token that was rejected. */
  let refresh: { rejected: string | null; result: Promise<string | null> } | null = null;

  function refreshFor(rejected: string | null): Promise<string | null> {
    if (refresh && refresh.rejected === rejected) return refresh.result;
    const onRefresh = options.onRefresh;
    const result = onRefresh
      ? Promise.resolve()
          .then(() => onRefresh())
          .then(
            (t) => t ?? null,
            (err: unknown) => {
              if (err instanceof ApiError) throw err;
              return null;
            },
          )
      : Promise.resolve(null);
    const entry = { rejected, result };
    refresh = entry;
    result.catch(() => {
      if (refresh === entry) refresh = null;
    });
    return result;
  }

  async function send(path: string, opts: RequestOptions, token: string | null) {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.authed && token) headers.authorization = `Bearer ${token}`;
    try {
      return await doFetch!(base + path, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: 'no-store',
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR);
    }
  }

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const authed = opts.authed ?? true;
    const token = authed ? ((await options.getAccessToken()) ?? null) : null;
    let res = await send(path, { ...opts, authed }, token);

    if (res.status === 401 && authed && options.onRefresh) {
      const fresh = await refreshFor(token);
      if (fresh) res = await send(path, { ...opts, authed }, fresh);
    }

    let text: string;
    try {
      text = await res.text();
    } catch {
      // Connection dropped while reading the body.
      throw new ApiError(0, NETWORK_ERROR);
    }
    const body = parseBody(text);
    if (!res.ok) throw toApiError(res.status, body);
    return body as T;
  }

  const seg = encodeURIComponent;

  return {
    auth: {
      register: (input: RegisterInput) =>
        request<AuthResult>('/auth/register', { method: 'POST', body: input, authed: false }),
      login: (input: LoginInput) =>
        request<AuthResult>('/auth/login', { method: 'POST', body: input, authed: false }),
      refresh: (refreshToken: string) =>
        request<TokenPair>('/auth/refresh', {
          method: 'POST',
          body: { refreshToken },
          authed: false,
        }),
      logout: (refreshToken: string) =>
        request<void>('/auth/logout', { method: 'POST', body: { refreshToken }, authed: false }),
      me: () => request<Me>('/me'),
    },
    orgs: {
      list: () => request<OrgWithRoles[]>('/orgs'),
      get: (orgId: string) => request<Org>(`/orgs/${seg(orgId)}`),
      create: (input: CreateOrgInput) => request<Org>('/orgs', { method: 'POST', body: input }),
      invite: (orgId: string, input: CreateInvitationInput) =>
        request<Invitation>(`/orgs/${seg(orgId)}/invitations`, { method: 'POST', body: input }),
      acceptInvite: (token: string) =>
        request<AcceptInvitationResult>(`/invitations/${seg(token)}/accept`, { method: 'POST' }),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
