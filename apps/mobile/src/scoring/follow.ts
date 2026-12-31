/** How often a phone asks whether another one changed the match. */
export const FAST_MS = 10_000;
export const SLOW_MS = 30_000;
/** So long without a change, it asks less often. */
export const CALM_AFTER_MS = 2 * 60_000;
/** Up to this much is added, so that the phones at a match do not all ask at once. */
const SPREAD = 0.2;

/** Asks again and again while it may. There is one for each open match. */
export interface Follower {
  /** The server was just heard, or something changed about whether to ask: counts from now. */
  plan(): void;
  /** The match has changed. */
  changed(): void;
}

export function createFollower(deps: {
  may: () => boolean;
  /** Nothing much can change. */
  calm: () => boolean;
  /** How long to leave the server alone at least. */
  pause: () => number;
  ask: () => Promise<void>;
}): Follower {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changedAt = Date.now();
  function plan(): void {
    clearTimeout(timer);
    if (!deps.may()) return;
    const calm = deps.calm() || Date.now() - changedAt >= CALM_AFTER_MS;
    const wait = Math.floor((calm ? SLOW_MS : FAST_MS) * (1 + Math.random() * SPREAD));
    timer = setTimeout(ask, Math.max(wait, deps.pause()));
  }
  function ask(): void {
    // Something is being sent, for example. Its end plans the next question.
    if (deps.may()) void deps.ask().finally(plan);
  }
  return {
    plan,
    changed() {
      changedAt = Date.now();
    },
  };
}
