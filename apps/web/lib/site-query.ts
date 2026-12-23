import { ApiError, type Page } from '@ss/sdk';

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** One value of a query parameter: the first when it is repeated, undefined when missing or empty. */
export function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value) || undefined;
}

/** A path with the given parameters; those that are undefined are left out. */
export function withQuery(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value) query.set(name, value);
  return query.size > 0 ? `${path}?${query}` : path;
}

/**
 * The page of a list at `cursor`. A cursor that the API refuses, such as one cut
 * short in a shared link, gives the first page. `first` tells which it became.
 */
export async function pageAt<T>(
  load: (cursor?: string) => Promise<Page<T>>,
  cursor: string | undefined,
): Promise<Page<T> & { first: boolean }> {
  if (cursor) {
    try {
      return { ...(await load(cursor)), first: false };
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 400) throw err;
    }
  }
  return { ...(await load()), first: true };
}
