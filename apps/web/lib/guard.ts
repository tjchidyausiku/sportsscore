import 'server-only';
import { ApiError } from '@ss/sdk';
import { redirect } from 'next/navigation';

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
