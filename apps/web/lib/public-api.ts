import 'server-only';
import { ApiError, createPublicClient, type FetchLike, type PublicSite } from '@ss/sdk';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { apiUrl, internalApiHeaders, publicCacheSeconds } from './env';

/**
 * Successful answers of the public API, kept for PUBLIC_CACHE_SECONDS from the
 * moment they were asked for and never served after that. Next's `revalidate`
 * is not used: it serves an expired answer once more and does not store a 404,
 * so an unpublished site could stay visible. Errors are not kept.
 *
 * The maps live on `globalThis` so that middleware and pages, which are bundled
 * separately, share them.
 */
interface Store {
  /** By request URL, which holds the slug and the whole query. Oldest first. */
  answers: Map<string, { text: string; expiresAt: number }>;
  /** One request per URL at a time; everyone who asks meanwhile gets its answer. */
  pending: Map<string, Promise<Answer>>;
}

interface Answer {
  status: number;
  ok: boolean;
  text: string;
}

const MAX_ANSWERS = 500;
const TIMEOUT_MS = 5000;

const STORE = Symbol.for('ss.web.publicApiCache');
const holder = globalThis as unknown as Record<typeof STORE, Store | undefined>;
const store: Store = (holder[STORE] ??= { answers: new Map(), pending: new Map() });

/** For tests. */
export function clearSiteCache(): void {
  store.answers.clear();
  store.pending.clear();
}

function remember(url: string, text: string, expiresAt: number): void {
  const { answers } = store;
  const now = Date.now();
  if (expiresAt <= now) return;
  answers.delete(url);
  if (answers.size >= MAX_ANSWERS) {
    for (const [key, answer] of answers) if (answer.expiresAt <= now) answers.delete(key);
  }
  for (const key of answers.keys()) {
    if (answers.size < MAX_ANSWERS) break;
    answers.delete(key);
  }
  answers.set(url, { text, expiresAt });
}

async function ask(url: string, headers: Record<string, string>): Promise<Answer> {
  const expiresAt = Date.now() + publicCacheSeconds() * 1000;
  const res = await fetch(url, {
    headers,
    credentials: 'omit',
    cache: 'no-store',
    // Covers the body too, which is read here.
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (res.ok) remember(url, text, expiresAt);
  return { status: res.status, ok: res.ok, text };
}

/** Every request of the public client is a GET with the same headers, so the URL is the key. */
const cachedFetch: FetchLike = async (url, init) => {
  const known = store.answers.get(url);
  if (known && known.expiresAt > Date.now()) {
    return { status: 200, ok: true, text: () => Promise.resolve(known.text) };
  }
  let request = store.pending.get(url);
  if (!request) {
    request = ask(url, init.headers).finally(() => store.pending.delete(url));
    store.pending.set(url, request);
  }
  const { status, ok, text } = await request;
  return { status, ok, text: () => Promise.resolve(text) };
};

/** The public API of one site. Server-only: it carries the internal token. */
export function siteApi(slug: string) {
  return createPublicClient({
    baseUrl: apiUrl(),
    headers: internalApiHeaders(),
    fetch: cachedFetch,
  }).site(slug);
}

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
