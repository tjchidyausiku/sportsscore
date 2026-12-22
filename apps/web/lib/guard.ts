import 'server-only';
import { ApiError } from '@ss/sdk';
import { notFound, redirect } from 'next/navigation';

/**
 * Runs an API call from a Server Component; a 401 (session gone) sends the
 * user to the login page instead of erroring.
 */
export async function orLogin<T>(locale: string, call: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await call();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(`/${locale}/login`);
    throw err;
  }
  return result;
}

/**
 * Like `orLogin`, and a 404 from the API (unknown id, or another org's row:
 * the API answers both the same way) renders the not-found page.
 */
export async function orMissing<T>(locale: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) redirect(`/${locale}/login`);
      if (err.status === 404) notFound();
    }
    throw err;
  }
}
