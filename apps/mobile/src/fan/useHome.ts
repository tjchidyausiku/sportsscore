import type { PublicMatch, PublicSite } from '@ss/sdk';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFan } from '@/AppProvider';
import { eachLimited } from '@/scoring/limited';
import type { How } from './data';
import {
  competitionsOf,
  homeKey,
  homeSections,
  keysOf,
  MOST_SINGLE,
  unseen,
  type HomeSection,
} from './home';
import { keys, MANY } from './keys';
import { plan, targetsBySite, type Targets } from './plan';
import { steadyNow } from './steady';
import { useFollows } from './useFollows';
import { dueOf, isProvisional, useWatched } from './useLive';
import { useNow } from './useNow';
import { useRetry } from './useRetry';

/** Coming back to Home asks again only after this long, */
const FRESH_MS = 60_000;
/** and Home that stays open does so too. */
const RENEW_MS = 10 * 60_000;
/** The name, the timezone and the seasons of an organisation hardly change. */
const SLOW_MS = 6 * 60 * 60_000;
/** A site that is gone is asked for again after this long, or when somebody pulls. */
const GONE_MS = 60 * 60_000;
/** Organisations asked for at the same time. */
const AT_ONCE = 3;

export interface HomeView {
  sections: HomeSection[];
  /** Something is followed that can be shown. */
  follows: boolean;
  /** What the phone has was read. */
  ready: boolean;
  updating: boolean;
  /** From when the oldest part is that could not be updated. */
  staleSince: Date | null;
  /** Something could not be loaded, and nothing of it is on the phone. */
  failed: boolean;
  /** The organisations that could not be updated, and whether that is all of them. */
  failing: { names: string[]; all: boolean };
  refresh(): void;
}

export function useHome(): HomeView {
  const { data, site, onWake, inFront } = useFan();
  const { follows, hidden } = useFollows();
  const version = useSyncExternalStore(data.subscribe, data.version);
  const now = useNow();
  const sites = useMemo(() => targetsBySite(follows), [follows]);
  /** What of them the phone has was read; another list has to be read first. */
  const [readFor, setReadFor] = useState<ReadonlyMap<string, Targets> | null>(null);
  const [updating, setUpdating] = useState(false);
  const last = useRef({ sites: null as typeof sites | null, at: -Infinity });
  const goneAt = useRef(-Infinity);
  const turn = useRef(0);

  const update = useCallback(
    async (how: How) => {
      const own = ++turn.current;
      last.current = { sites, at: steadyNow() };
      setUpdating(true);
      const isOld = (key: string): boolean => {
        const { at, failure } = data.entry(key);
        if (how === 'pull' || at === null || failure !== null) return true;
        return Math.abs(Date.now() - at) > SLOW_MS;
      };

      // First everything that is on the phone.
      await Promise.all(
        [...sites].map(async ([slug, targets]) => {
          await Promise.all([keys.site(slug), keys.competitions(slug)].map(data.read));
          await Promise.all(keysOf(data, slug, targets, Date.now()).map(data.read));
          // The list of everything says which more are needed.
          await Promise.all(keysOf(data, slug, targets, Date.now()).map(data.read));
        }),
      );
      if (turn.current !== own) return;
      setReadFor(sites);

      await eachLimited([...sites], AT_ONCE, async ([slug, targets]) => {
        if (turn.current !== own) return;
        const api = site(slug);
        const gone = () => data.entry(keys.site(slug)).failure === 'unpublished';
        const about = [
          { key: keys.site(slug), ask: () => api.get() as Promise<unknown> },
          ...(targets.competitions.length > 0
            ? [{ key: keys.competitions(slug), ask: () => api.competitions() }]
            : []),
        ];
        await Promise.all(
          about.filter(({ key }) => isOld(key)).map(({ key, ask }) => data.load(key, ask, how)),
        );
        if (gone()) return;
        const { filters } = plan(targets, competitionsOf(data, slug), new Date());
        await Promise.all(
          filters.flatMap((filter) =>
            (['upcoming', 'results'] as const).map((view) => {
              const all = Object.keys(filter).length === 0 ? MANY : {};
              const ask = () => api.fixtures({ ...filter, ...all, view });
              return data.load(homeKey(slug, filter, view), ask, how);
            }),
          ),
        );
        if (gone()) return;
        const more = unseen(data, slug, targets, Date.now());
        const known = (id: string) => data.entry<PublicMatch>(keys.match(slug, id));
        const isOver = (id: string) => known(id).data?.status === 'COMPLETED';
        await Promise.all([
          ...more.filters.map((filter) =>
            data.load(
              keys.fixtures(slug, filter, 'upcoming'),
              () => api.fixtures({ ...filter, view: 'upcoming' }),
              how,
            ),
          ),
          ...more.matches
            .filter((id) => {
              const { data: match, failure } = known(id);
              // One that is over, or gone, stays that, unless its result is to be confirmed.
              if (how === 'pull') return true;
              if (failure === 'missing') return false;
              return match?.status !== 'COMPLETED' || isProvisional(match);
            })
            // Those that are not over first: results that nobody confirms must not take their places.
            .sort((a, b) => Number(isOver(a)) - Number(isOver(b)))
            .slice(0, MOST_SINGLE)
            .map((id) => data.load(keys.match(slug, id), () => api.fixture(id), how)),
        ]);
      });
      if (turn.current !== own) return;
      setUpdating(false);
      if (hidden.length > 0 && (how === 'pull' || steadyNow() - goneAt.current > GONE_MS)) {
        goneAt.current = steadyNow();
        await eachLimited(hidden, AT_ONCE, (slug) =>
          data.load(keys.site(slug), () => site(slug).get(), how),
        );
      }
    },
    [data, site, sites, hidden],
  );

  const lookAgain = useCallback(() => {
    const { sites: before, at } = last.current;
    if (before !== sites || steadyNow() - at > FRESH_MS) void update('stale');
  }, [sites, update]);
  /** Whether something could not be updated, for what is not drawn. */
  const hasFailed = useRef(false);
  useFocusEffect(
    useCallback(() => {
      lookAgain();
      return onWake((why) => {
        if (why === 'server') return;
        if (hasFailed.current) void update('retry');
        else lookAgain();
      });
    }, [lookAgain, update, onWake]),
  );

  const view = useMemo(() => {
    const slugs = [...sites.keys()];
    const failing = slugs.filter((slug) =>
      keysOf(data, slug, sites.get(slug) as Targets, now).some(
        (key) => data.entry(key).failure === 'unreachable',
      ),
    );
    const ages = failing
      .flatMap((slug) => keysOf(data, slug, sites.get(slug) as Targets, now))
      .map((key) => data.entry(key))
      .flatMap(({ failure, at }) => (failure === 'unreachable' && at !== null ? [at] : []));
    return {
      sections: homeSections(data, sites, now),
      staleSince: ages.length > 0 ? new Date(Math.min(...ages)) : null,
      failed: failing.length > 0,
      failing: {
        names: failing.map((slug) => data.entry<PublicSite>(keys.site(slug)).data?.name ?? slug),
        all: failing.length === slugs.length,
      },
    };
    // `version` stands for what is in `data`.
  }, [data, version, sites, now]);

  // Home that stays open: what failed is tried again, and the rest does not grow old.
  const { failed } = view;
  useEffect(() => {
    hasFailed.current = failed;
  }, [failed]);
  useRetry(
    failed,
    useCallback(() => update('retry'), [update]),
  );
  useFocusEffect(
    useCallback(() => {
      const old = now > 0 && steadyNow() - last.current.at > RENEW_MS;
      if (old && inFront()) lookAgain();
    }, [now, inFront, lookAgain]),
  );
  useEffect(
    () => () => {
      turn.current += 1;
    },
    [],
  );

  useWatched(
    view.sections.flatMap(({ matches }) =>
      matches.flatMap(({ site: { slug }, fixture }) => dueOf(slug, [fixture], now)),
    ),
  );

  return {
    ...view,
    follows: sites.size > 0,
    ready: readFor === sites,
    updating,
    refresh: () => void update('pull'),
  };
}
