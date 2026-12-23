/** A table behind the division's results is re-read this often... */
export const REFRESH_EVERY_MS = 2_000;
/** ...until it has been stale this long, after which the page says so instead of waiting on. */
export const GIVE_UP_AFTER_MS = 30_000;

export function refreshStep(elapsedMs: number): 'refresh' | 'giveUp' {
  return elapsedMs >= GIVE_UP_AFTER_MS ? 'giveUp' : 'refresh';
}
