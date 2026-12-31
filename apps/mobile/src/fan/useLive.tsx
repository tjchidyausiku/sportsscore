import { verificationOf, type PublicFixture } from '@ss/sdk';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useFan } from '@/AppProvider';
import type { Known } from './book';
import type { Watched } from './live';

/** Watched from so long before the kickoff, */
const EARLY_MS = 10 * 60_000;
/** and so long after it when nobody has started it: it may be late, or nobody scores it. */
const LATE_MS = 3 * 60 * 60_000;
/**
 * A list follows a result that is still to be confirmed until so long after the kickoff. Most
 * are confirmed soon after the match or not for a long time, and in a league that never does it
 * every list of results would keep a connection open. The page of a match has no such limit.
 */
const CONFIRM_MS = 24 * 60 * 60_000;
/** The API counts a match that is still in play after this as forgotten. */
export const FORGOTTEN_MS = 24 * 60 * 60_000;

/** Whether the match is over with a result that is still to be confirmed. */
export const isProvisional = (fixture: PublicFixture): boolean =>
  verificationOf(fixture) === 'provisional';

/** Whether a match is in play, or could be at any moment, or may soon be confirmed. */
export function isDue(fixture: PublicFixture, now: number): boolean {
  const { status, kickoffAt } = fixture;
  const since = now - Date.parse(kickoffAt);
  if (isProvisional(fixture)) return since < CONFIRM_MS;
  if (status === 'LIVE') return since < FORGOTTEN_MS;
  return status === 'SCHEDULED' && since >= -EARLY_MS && since < LATE_MS;
}

/** Keeps these matches up to date while the page is on screen. */
export function useWatched(matches: readonly Watched[]): void {
  const { live } = useFan();
  const focused = useIsFocused();
  const page = useRef({});
  // The matches of a page are the same ones most of the time.
  const text = JSON.stringify(focused ? matches : []);
  useEffect(() => {
    live.want(page.current, JSON.parse(text) as Watched[]);
  }, [live, text]);
  useEffect(() => {
    const own = page.current;
    return () => live.want(own, []);
  }, [live]);
}

/** The same for matches of one site: those that `isDue`. */
export function useLive(slug: string, ids: readonly string[]): void {
  useWatched(ids.map((id) => ({ slug, id, rank: 0 })));
}

/** Lower goes first: what is in play, then what is about to be, then results, the latest first. */
function rankOf({ status, kickoffAt }: PublicFixture, now: number): number {
  if (status === 'LIVE') return 0;
  const away = Math.abs(now - Date.parse(kickoffAt));
  return status === 'SCHEDULED' ? 1 + away : 1 + LATE_MS + away;
}

/** Those of the matches that are worth watching, the most urgent first. */
export const dueOf = (slug: string, matches: readonly PublicFixture[], now: number): Watched[] =>
  matches
    .filter((match) => isDue(match, now))
    .map((match) => ({ slug, id: match.id, rank: rankOf(match, now) }));

/** Gives each match as it was last heard of, from whichever side. */
export function useNewest(): (fixture: PublicFixture) => Known {
  const { data } = useFan();
  const version = useSyncExternalStore(data.subscribe, data.version);
  // Another function after every change, so that what is made with it is made again.
  return useCallback((fixture) => data.newest(fixture), [data, version]);
}

/** A list of matches of one site as they are now, kept up to date while it is on screen. */
export function useMatchList(slug: string, items: readonly PublicFixture[], now: number): Known[] {
  const newest = useNewest();
  const known = useMemo(() => items.map(newest), [items, newest]);
  useWatched(
    dueOf(
      slug,
      known.map(({ fixture }) => fixture),
      now,
    ),
  );
  return known;
}
