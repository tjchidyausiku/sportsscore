import { invalid } from '../competitions/common';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** The `limit` of a public list as it came in the query string, or 400 `errorKey`. */
export function parseLimit(value: unknown, errorKey: string, max = MAX_LIMIT): number {
  if (value === undefined) return DEFAULT_LIMIT;
  const limit = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > max) throw invalid(errorKey);
  return limit;
}
