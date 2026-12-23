import 'server-only';
import { ApiError, createPublicClient, type FetchLike, type PublicSite } from '@ss/sdk';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { apiUrl, internalApiHeaders } from './env';
import { sharedCache } from './shared-cache';

interface Answer {
  status: number;
  ok: boolean;
  text: string;
}

const TIMEOUT_MS = 5000;

/**
 * Successful answers of the public API, by request URL, which holds the slug and the
 * whole query. Next's `revalidate` is not used: it serves an expired answer once more
 * and does not store a 404, so an unpublished site could stay visible. Errors are not kept.
 */
const answers = sharedCache<Answer>('answers', 500, (answer) => answer.ok);
/** Those to requests with a cursor: a visitor can ask for any number, so they have their own room. */
const furtherPages = sharedCache<Answer>('further-pages', 100, (answer) => answer.ok);

async function ask(url: string, headers: Record<string, string>): Promise<Answer> {
  const res = await fetch(url, {
    headers,
    credentials: 'omit',
    cache: 'no-store',
    // Covers the body too, which is read here.
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: res.status, ok: res.ok, text: await res.text() };
}

const toResponse = ({ status, ok, text }: Answer) => ({
  status,
  ok,
  text: () => Promise.resolve(text),
});

/** Every request of the public client is a GET with the same headers, so the URL is the key. */
const cachedFetch: FetchLike = async (url, init) => {
  const cache = new URL(url).searchParams.has('cursor') ? furtherPages : answers;
  return toResponse((await cache(url, () => ask(url, init.headers))).value);
};

const plainFetch: FetchLike = async (url, init) => toResponse(await ask(url, init.headers));

function client(slug: string, fetch: FetchLike) {
  return createPublicClient({ baseUrl: apiUrl(), headers: internalApiHeaders(), fetch }).site(slug);
}

/** The public API of one site. Server-only: it carries the internal token. */
export const siteApi = (slug: string) => client(slug, cachedFetch);

/** The same without the shared cache, for a caller that keeps what it makes of the answers. */
export const uncachedSiteApi = (slug: string) => client(slug, plainFetch);

/** What the API found, or null for its 404. Any other failure is thrown. */
export async function findItem<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** The same for a page about the item: not-found when there is none. */
export async function loadItem<T>(load: Promise<T>): Promise<T> {
  return (await findItem(load)) ?? notFound();
}

/** The site, or null when there is none or it is not published. Any other failure is thrown. */
export const findSite = cache((slug: string): Promise<PublicSite | null> =>
  findItem(siteApi(slug).get()),
);

/** The site a page is about, once per request; not-found when it is not public. */
export async function loadSite(slug: string): Promise<PublicSite> {
  return (await findSite(slug)) ?? notFound();
}
