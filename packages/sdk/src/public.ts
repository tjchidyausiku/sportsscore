import {
  apiBase,
  ApiError,
  NETWORK_ERROR,
  readJson,
  resolveFetch,
  seg,
  type FetchLike,
  type FetchResponseLike,
} from './http';
import type { OrgType } from './types';

/** A published organisation (`GET /v1/public/sites/:slug`). */
export interface PublicSite {
  slug: string;
  name: string;
  type: OrgType;
  /** A path such as `/media/<key>`, served by every web host. */
  logoUrl: string | null;
  /** `#rrggbb` */
  primaryColor: string | null;
  /** IANA name, e.g. `Africa/Harare`. */
  timezone: string;
  defaultLocale: string;
  showPlayers: boolean;
  tagline: string | null;
  about: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  links: {
    facebook: string | null;
    instagram: string | null;
    x: string | null;
    youtube: string | null;
  };
}

export interface PublicDivision {
  id: string;
  name: string;
}

export interface PublicSeason {
  id: string;
  name: string;
  /** YYYY-MM-DD */
  startsOn: string;
  endsOn: string;
  /** True for exactly one season of a competition that has any. */
  current: boolean;
  divisions: PublicDivision[];
}

export interface PublicCompetition {
  id: string;
  name: string;
  sport: string;
  /** Newest first. */
  seasons: PublicSeason[];
}

export interface PublicClientOptions {
  /** API origin, e.g. `http://localhost:4000`; the `/v1` prefix is added here. */
  baseUrl: string;
  fetch?: FetchLike;
  /** Sent with every request. */
  headers?: Record<string, string>;
}

/**
 * Client for the public, read-only API. It never sends cookies or a session.
 * Failures are ApiErrors, as with createApiClient.
 */
export function createPublicClient(options: PublicClientOptions) {
  const base = `${apiBase(options.baseUrl)}/public`;
  const doFetch = resolveFetch(options.fetch);

  async function get<T>(path: string): Promise<T> {
    let res: FetchResponseLike;
    try {
      res = await doFetch(base + path, {
        method: 'GET',
        headers: { accept: 'application/json', ...options.headers },
        credentials: 'omit',
      });
    } catch {
      throw new ApiError(0, NETWORK_ERROR);
    }
    return readJson<T>(res);
  }

  return {
    site: (slug: string) => {
      const site = `/sites/${seg(slug)}`;
      return {
        get: () => get<PublicSite>(site),
        competitions: () => get<PublicCompetition[]>(`${site}/competitions`),
      };
    },
  };
}

export type PublicClient = ReturnType<typeof createPublicClient>;
