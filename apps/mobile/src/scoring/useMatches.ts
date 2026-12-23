import type { ScoringFixture } from '@ss/sdk';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { noAnswer } from '@/api/http';
import { useKeyValue, useScoring, useSession, useStore } from '@/AppProvider';
import { eachLimited } from './limited';
import {
  groupMatches,
  isNear,
  listRange,
  scoringOrgs,
  type ListedMatch,
  type MatchDay,
} from './matches';

/** Coming back to the list asks the server again only after this long. */
const FRESH_MS = 60_000;

/** The last answer for each organisation. */
type Lists = Record<string, { at: number; fixtures: ScoringFixture[] }>;
interface Saved {
  userId: string;
  lists: Lists;
}

export interface MatchList {
  days: MatchDay[];
  /** Unsent actions by match; matches without any are left out. */
  unsent: ReadonlyMap<string, number>;
  /** When the oldest part of the list was received; null when nothing ever was. */
  updatedAt: number | null;
  /** The last try gave no answer, or not for every organisation. */
  failed: boolean;
  /** Asking the server now. */
  updating: boolean;
  /** Asks now, also for the user's organisations and roles. */
  refresh(): void;
}

/** The matches that the signed-in user may open: from the phone at once, then from the server. */
export function useMatches(): MatchList {
  const { user, orgs, api, refreshProfile } = useSession();
  const store = useStore();
  const kv = useKeyValue();
  const scoring = useScoring();
  const userId = user?.id ?? null;
  const mine = useMemo(() => scoringOrgs(orgs), [orgs]);

  const [lists, setLists] = useState<Lists>({});
  const [unsent, setUnsent] = useState<ReadonlyMap<string, number>>(new Map());
  /** Matches with something unsent, which may be older than the list. */
  const [kept, setKept] = useState<ListedMatch[]>([]);
  const [failed, setFailed] = useState(false);
  const [updating, setUpdating] = useState(true);
  const current = useRef(userId);
  /** Which organisations were last asked for, and when. */
  const asked = useRef({ orgs: '', at: 0 });

  useEffect(() => {
    current.current = userId;
    return () => {
      current.current = null;
    };
  }, [userId]);

  const count = useCallback(async () => {
    if (userId === null) return;
    const found = new Map<string, number>();
    const matches: ListedMatch[] = [];
    for (const { orgId, fixture } of await store.packs(userId)) {
      const waiting = (await store.pending(fixture.id, userId)).length;
      const org = mine.find((o) => o.id === orgId);
      if (waiting === 0) continue;
      found.set(fixture.id, waiting);
      if (org) matches.push({ org, fixture });
    }
    if (current.current !== userId) return;
    setUnsent(found);
    setKept(matches);
  }, [store, userId, mine]);

  const update = useCallback(async () => {
    if (userId === null) return;
    const now = Date.now();
    asked.current = { orgs: mine.map((org) => org.id).join(), at: now };
    setUpdating(true);
    const saved = await kv.get<Saved>('matches');
    const known = saved?.userId === userId ? saved.lists : {};
    const next: Lists = {};
    for (const { id } of mine) if (known[id]) next[id] = known[id];
    if (current.current !== userId) return;
    setLists({ ...next });

    let complete = true;
    const near: ListedMatch[] = [];
    await Promise.all(
      mine.map(async (org) => {
        try {
          const fixtures = await api.scoring.fixtures(org.id, listRange(org, now));
          if (!Array.isArray(fixtures)) throw noAnswer();
          next[org.id] = { at: Date.now(), fixtures };
          for (const fixture of fixtures) if (isNear(fixture, now)) near.push({ org, fixture });
        } catch {
          complete = false;
        }
      }),
    );
    if (current.current !== userId) return;
    setLists(next);
    setFailed(!complete);
    // Then coming back to the list tries again at once.
    if (!complete) asked.current.at = 0;
    setUpdating(false);
    await kv.set('matches', { userId, lists: next } satisfies Saved);
    await eachLimited(near, 3, async ({ org, fixture }) => {
      // Only so that the match opens without a signal: the next update tries again.
      await scoring.savePack(org.id, fixture.id).catch(() => {});
    });
  }, [api, kv, mine, scoring, userId]);

  const lookAgain = useCallback(() => {
    void count();
    const { orgs: before, at } = asked.current;
    const same = before === mine.map((org) => org.id).join();
    if (!same || Date.now() - at > FRESH_MS) void update();
  }, [count, update, mine]);

  useFocusEffect(
    useCallback(() => {
      lookAgain();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') lookAgain();
      });
      return () => subscription.remove();
    }, [lookAgain]),
  );

  const days = useMemo(() => {
    const listed = mine.flatMap((org) =>
      (lists[org.id]?.fixtures ?? []).map((fixture) => ({ org, fixture })),
    );
    const ids = new Set(listed.map(({ fixture }) => fixture.id));
    return groupMatches(
      [...listed, ...kept.filter(({ fixture }) => !ids.has(fixture.id))],
      Date.now(),
    );
  }, [mine, lists, kept]);
  const times = Object.values(lists).map(({ at }) => at);

  return {
    days,
    unsent,
    updatedAt: times.length > 0 ? Math.min(...times) : null,
    failed,
    updating,
    refresh: () => void Promise.all([refreshProfile(), update(), count()]),
  };
}
