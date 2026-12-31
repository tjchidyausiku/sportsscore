import { ApiError, type FetchLike } from '@ss/sdk';

/** No request may take longer, or a dead connection would look like a slow one for minutes. */
export const REQUEST_MS = 15_000;

/** An answer that is not the API's: a public Wi-Fi answers with its own page, for example. */
export const noAnswer = (): ApiError => new ApiError(0, 'errors.network');

/**
 * The platform's fetch with a limit of time, which includes reading the answer. `signal` ends
 * it earlier.
 */
export function limitedFetch(signal?: AbortSignal): FetchLike {
  return async (url, { method, headers, body }) => {
    if (signal?.aborted) throw noAnswer();
    const own = new AbortController();
    let stop = (): void => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = () => {
        own.abort();
        reject(noAnswer());
      };
    });
    const timer = setTimeout(stop, REQUEST_MS);
    signal?.addEventListener('abort', stop);
    const ask = async () => {
      const res = await fetch(url, {
        method,
        headers,
        body: body as BodyInit | undefined,
        // The API knows no cookies.
        credentials: 'omit',
        signal: own.signal,
      });
      const text = await res.text();
      return { status: res.status, ok: res.ok, headers: res.headers, text: async () => text };
    };
    try {
      return await Promise.race([stopped, ask()]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  };
}
