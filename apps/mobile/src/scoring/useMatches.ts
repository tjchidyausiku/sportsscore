import { ApiError, type ScoringFixture } from '@ss/sdk';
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

/** The last answer for each organisation, and when it was asked for. */
type Lists = Record<string, { at: number; fixtures: ScoringFixture[] }>;
interface Saved {
  userId: string;
  lists: Lists;
}

export interface MatchList {
  days: MatchDay[];
  /** Unsent actions by match; matches without any are left out. */
  unsent: ReadonlyMap<string, number>;
  /** Actions by match that the server refused and the user has not dismissed. */
  problems: ReadonlyMap<string, number>;
  /** How old the oldest part of the list is; null when nothing was ever received. */
  updatedAt: number | null;
  /** The last try gave no answer, or not for every organisation. */
  failed: boolean;
  /** This phone's database failed: what is shown or kept may not be complete. */
  broken: boolean;
  /** Asking the server now. */
  updating: boolean;
  /** Asks now, also for the user's organisations and roles. */
  refresh(): void;
}

/**
 * The matches that the signed-in user may open: from the phone at once, then from the server.
 * With those that have something unsent or refused, whatever the user may do now. For one user:
 * use a `key` where it can change.
 */
export function useMatches(): MatchList {
  const { user, orgs, api, refreshProfile } = useSession();
  const store = useStore();
  const kv = useKeyValue();
  const scoring = useScoring();
  const userId = user?.id ?? null;
  const mine = useMemo(() => scoringOrgs(orgs), [orgs]);

  const [lists, setLists] = useState<Lists>({});
  const [unsent, setUnsent] = useState<ReadonlyMap<string, number>>(new Map());
  const [problems, setProblems] = useState<ReadonlyMap<string, number>>(new Map());
  /** Matches with something unsent or refused. The list may not have them. */
  const [kept, setKept] = useState<ListedMatch[]>([]);
  const [failed, setFailed] = useState(false);
  const [updating, setUpdating] = useState(true);
  const [countBroken, setCountBroken] = useState(false);
  const [listBroken, setListBroken] = useState(false);
  /** Only the latest says whether the list failed or is being updated. */
  const updates = useRef(0);
  const counts = useRef(0);
  /** The lists as last received or read; null before the first time. */
  const known = useRef<Lists | null>(null);
  /**
   * The organisations of the latest update, each with the update whose answer is in `known`.
   * An answer counts unless a newer one is there already: the newer question may still fail.
   */
  const accepted = useRef(new Map<string, number>());
  /** Whose list is on screen; null when it is gone. */
  const current = useRef<string | null>(null);
  /** Which organisations were last asked for, and when. */
  const asked = useRef({ orgs: '', at: 0 });

  useEffect(() => {
    current.current = userId;
    return () => {
      current.current = null;
      updates.current += 1;
      counts.current += 1;
    };
  }, [userId]);

  const count = useCallback(async () => {
    if (userId === null) return;
    const turn = ++counts.current;
    const waiting = new Map<string, number>();
    const refused = new Map<string, number>();
    const matches: ListedMatch[] = [];
    let broken = false;
    try {
      for (const { orgId, fixture, timezone } of await store.packs(userId)) {
        const ops = (await store.pending(fixture.id, userId)).length;
        const mistakes = (await store.problems(fixture.id)).filter((p) => p.userId === userId);
        if (ops > 0) waiting.set(fixture.id, ops);
        if (mistakes.length > 0) refused.set(fixture.id, mistakes.length);
        if (ops === 0 && mistakes.length === 0) continue;
        const org = orgs.find((o) => o.id === orgId) ?? { id: orgId, name: '', timezone };
        matches.push({ org, fixture });
      }
    } catch {
      broken = true;
    }
    if (counts.current !== turn) return;
    setCountBroken(broken);
    // What was counted before is nearer the truth than half a count.
    if (broken) return;
    setUnsent(waiting);
    setProblems(refused);
    setKept(matches);
  }, [store, userId, orgs]);

  const update = useCallback(async () => {
    if (userId === null) return;
    const turn = ++updates.current;
    const latest = () => updates.current === turn;
    const now = Date.now();
    asked.current = { orgs: mine.map((org) => org.id).join(), at: now };
    setUpdating(true);
    let broken = false;
    if (known.current === null) {
      let saved: Saved | null = null;
      try {
        saved = await kv.get<Saved>('matches');
      } catch {
        // The server's answer takes its place.
        broken = true;
      }
      if (!latest()) return;
      known.current = saved?.userId === userId ? saved.lists : {};
    }
    const own: Lists = {};
    const turns = new Map<string, number>();
    for (const { id } of mine) {
      const list = known.current[id];
      if (list) own[id] = list;
      turns.set(id, accepted.current.get(id) ?? 0);
    }
    known.current = own;
    accepted.current = turns;
    setLists(own);

    let complete = true;
    const near: ListedMatch[] = [];
    await Promise.all(
      mine.map(async (org) => {
        try {
          const fixtures = await api.scoring.fixtures(org.id, listRange(org, now));
          if (!Array.isArray(fixtures)) throw noAnswer();
          const newest = accepted.current.get(org.id);
          if (current.current !== userId || newest === undefined || newest > turn) return;
          accepted.current.set(org.id, turn);
          known.current = { ...known.current, [org.id]: { at: now, fixtures } };
          setLists(known.current);
          for (const fixture of fixtures) if (isNear(fixture, now)) near.push({ org, fixture });
        } catch {
          complete = false;
        }
      }),
    );
    if (current.current !== userId) return;
    if (latest()) {
      setFailed(!complete);
      // Then coming back to the list tries again at once.
      if (!complete) asked.current.at = 0;
      setUpdating(false);
    }
    try {
      await kv.set('matches', { userId, lists: known.current } satisfies Saved);
    } catch {
      broken = true;
    }
    await eachLimited(near, 3, async ({ org, fixture }) => {
      // A newer answer brings its own.
      if (current.current !== userId || accepted.current.get(org.id) !== turn) return;
      try {
        await scoring.savePack(org.id, fixture.id);
      } catch (err) {
        // Only so that the match opens without a signal: the next update asks again.
        if (!(err instanceof ApiError)) broken = true;
      }
    });
    if (current.current === userId && (broken || latest())) setListBroken(broken);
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
    problems,
    updatedAt: times.length > 0 ? Math.min(...times) : null,
    failed,
    broken: countBroken || listBroken,
    updating,
    refresh: () => void Promise.all([refreshProfile(), update(), count()]),
  };
}
