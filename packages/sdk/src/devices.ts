import {
  ApiError,
  apiBase,
  NETWORK_ERROR,
  readJson,
  resolveFetch,
  type FetchInit,
  type FetchLike,
  type FetchResponseLike,
} from './http';
import type { MaybePromise } from './client';

export type DevicePlatform = 'ios' | 'android';
export type DeviceLocale = 'en' | 'sn' | 'nd';
export type FollowKind = 'TEAM' | 'COMPETITION' | 'FIXTURE';

/**
 * A phone's `<deviceId>.<secret>`, or null before it registered. Sent as the
 * `x-device` header.
 */
export type DeviceCredential = () => MaybePromise<string | null | undefined>;

export const DEVICE_HEADER = 'x-device';

/** The header of the phone, or none: also when its credential cannot be read. */
export async function deviceHeaders(
  credential: DeviceCredential | undefined,
): Promise<Record<string, string>> {
  try {
    const value = await credential?.();
    return value ? { [DEVICE_HEADER]: value } : {};
  } catch {
    return {};
  }
}

export interface RegisterDeviceInput {
  platform: DevicePlatform;
  locale: DeviceLocale;
}

/** Keep both: the secret is given only now. */
export interface DeviceRegistration {
  deviceId: string;
  secret: string;
}

export interface UpdateDeviceInput {
  /** An Expo push token; null stops notifications; left out, unchanged. */
  pushToken?: string | null;
  locale?: DeviceLocale;
}

/** A team, competition or fixture (by `kind`) of the organisation `slug`. */
export interface Follow {
  slug: string;
  kind: FollowKind;
  targetId: string;
}

export interface DeviceClientOptions {
  /** API origin, e.g. `http://localhost:4000`; the `/v1` prefix is added here. */
  baseUrl: string;
  fetch?: FetchLike;
  deviceCredential?: DeviceCredential;
}

/**
 * Client for a fan's phone: no account, no cookies. Failures are ApiErrors; a
 * 401 `devices.unauthorized` means the API does not know the credential.
 */
export function createDeviceClient(options: DeviceClientOptions) {
  const base = `${apiBase(options.baseUrl)}/devices`;
  const doFetch = resolveFetch(options.fetch);

  async function request<T>(
    method: FetchInit['method'],
    path: string,
    body?: unknown,
    credential = options.deviceCredential,
  ): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(await deviceHeaders(credential)),
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: FetchResponseLike;
    try {
      res = await doFetch(base + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: 'omit',
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR);
    }
    return readJson<T>(res);
  }

  return {
    /** A new phone; needs no credential. */
    register: (input: RegisterDeviceInput) =>
      request<DeviceRegistration>('POST', '', input, () => null),
    update: (input: UpdateDeviceInput) => request<void>('PATCH', '/me', input),
    /** Deletes the phone and what it follows. */
    remove: () => request<void>('DELETE', '/me'),
    follows: () => request<Follow[]>('GET', '/me/follows'),
    /**
     * Replaces them all (at most 200). The answer is what was kept: what the
     * public sites do not show is left out.
     */
    setFollows: (follows: Follow[]) => request<Follow[]>('PUT', '/me/follows', { follows }),
  };
}

export type DeviceClient = ReturnType<typeof createDeviceClient>;
