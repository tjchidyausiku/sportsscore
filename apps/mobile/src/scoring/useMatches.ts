import { ApiError, type ScoringFixture, type ScoringState } from '@ss/sdk';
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
  withState,
  type MatchOrg,
} from './matches';

/** Coming back to the list asks the server again only after this long. */
const FRESH_MS = 60_000;
/** Several matches are often sent one after another. They are worth one question. */
const SETTLE_MS = 500;

/** The revision of each match that the phone has saved. */
type Revisions = Record<string, number>;
/**
 * The last answer for each organisation, when it was asked for, and what the phone knew of the
 * matches then. A match that it knows a later revision of has changed since; the phone's clock,
 * which may be wrong, has no part in that.
 */
interface List {
  at: number;
  fixtures: ScoringFixture[];
  seen?: Revisions;
  /** Of the matches joined with a code, by match: they are of any organisation. */
  orgs?: Record<string, MatchOrg>;
}
type Lists = Record<string, List>;
/** Where `Lists` has the matches joined with a code. No organisation has this id. */
const JOINED = 'joined';
interface Saved {
  userId: string;
  lists: Lists;
}

/** `org`: whose list it is; without one, each match has its own. */
const matchesOf = ({ fixtures, orgs = {} }: List, org?: MatchOrg): ListedMatch[] =>
  fixtures.flatMap((fixture) => {
    const of = org ?? orgs[fixture.id];
    return of ? [{ org: of, fixture, joined: !org }] : [];
  });

export interface MatchList {
  days: MatchDay[];
  /** Unsent actions by match; matches without any are left out. */
  unsent: ReadonlyMap<string, number>;
  /** Matches that were finished on this phone, which the server does not know yet. */
  finished: ReadonlySet<string>;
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
 * The matches that the signed-in user may open, by role or with a code: from the phone at once,
 * then from the server. With those that have something unsent or refused, whatever the user may do now. For one user:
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
  /** What the phone last heard of each match that it has saved. */
  const [states, setStates] = useState<ReadonlyMap<string, ScoringState>>(new Map());
  const [finished, setFinished] = useState<ReadonlySet<string>>(new Set());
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
    const ends = new Set<string>();
    const heard = new Map<string, ScoringState>();
    const matches: ListedMatch[] = [];
    let broken = false;
    try {
      for (const { orgId, orgName, byCode, fixture, timezone, state } of await store.packs(
        userId,
      )) {
        heard.set(fixture.id, state);
        const mine = await store.pending(fixture.id, userId);
        const ops = mine.length;
        const mistakes = (await store.problems(fixture.id)).filter((p) => p.userId === userId);
        if (ops > 0) waiting.set(fixture.id, ops);
        if (mine.some((op) => op.kind === 'finish')) ends.add(fixture.id);
        if (mistakes.length > 0) refused.set(fixture.id, mistakes.length);
        if (ops === 0 && mistakes.length === 0) continue;
        const org = orgs.find((o) => o.id === orgId) ?? { id: orgId, name: orgName, timezone };
        matches.push({ org, fixture: withState(fixture, state), joined: byCode });
      }
    } catch {
      broken = true;
    }
    if (counts.current !== turn) return;
    setCountBroken(broken);
    // What was counted before is nearer the truth than half a count.
    if (broken) return;
    setUnsent(waiting);
    setFinished(ends);
    setStates(heard);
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
    for (const id of [...mine.map((org) => org.id), JOINED]) {
      const list = known.current[id];
      if (list) own[id] = list;
      turns.set(id, accepted.current.get(id) ?? 0);
    }
    known.current = own;
    accepted.current = turns;
    setLists(own);

    // Before asking: what the phone hears after this may be newer than the answer.
    let seen: Revisions | undefined;
    try {
      const packs = await store.packs(userId);
      seen = Object.fromEntries(packs.map(({ fixture, state }) => [fixture.id, state.revision]));
    } catch {
      broken = true;
    }

    let complete = true;
    const near: ListedMatch[] = [];
    async function ask(id: string, question: () => Promise<Pick<List, 'fixtures' | 'orgs'>>) {
      try {
        const list: List = { at: now, seen, ...(await question()) };
        const newest = accepted.current.get(id);
        if (current.current !== userId || newest === undefined || newest > turn) return;
        accepted.current.set(id, turn);
        known.current = { ...known.current, [id]: list };
        setLists(known.current);
        const matches = matchesOf(
          list,
          mine.find((org) => org.id === id),
        );
        near.push(...matches.filter(({ fixture }) => isNear(fixture, now)));
      } catch {
        complete = false;
      }
    }
    await Promise.all([
      ...mine.map((org) =>
        ask(org.id, async () => {
          const fixtures = await api.scoring.fixtures(org.id, listRange(org, now));
          if (!Array.isArray(fixtures)) throw noAnswer();
          return { fixtures };
        }),
      ),
      ask(JOINED, async () => {
        const joined = await api.scoring.joined();
        if (!Array.isArray(joined)) throw noAnswer();
        return {
          fixtures: joined.map(({ fixture }) => fixture),
          orgs: Object.fromEntries(joined.map(({ org, fixture }) => [fixture.id, org])),
        };
      }),
    ]);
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
    await eachLimited(near, 3, async ({ org, fixture, joined }) => {
      // A newer answer brings its own.
      const from = joined ? JOINED : org.id;
      if (current.current !== userId || accepted.current.get(from) !== turn) return;
      try {
        await scoring.savePack(org.id, fixture.id);
      } catch (err) {
        // Only so that the match opens without a signal: the next update asks again.
        if (!(err instanceof ApiError)) broken = true;
      }
    });
    if (current.current === userId && (broken || latest())) setListBroken(broken);
  }, [api, kv, mine, scoring, store, userId]);

  const lookAgain = useCallback(() => {
    void count();
    const { orgs: before, at } = asked.current;
    const same = before === mine.map((org) => org.id).join();
    if (!same || Date.now() - at > FRESH_MS) void update();
  }, [count, update, mine]);

  /** The list is what the user looks at. */
  const focused = useRef(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = scoring.onAnswer(() => {
      // The server has a newer status and score than the list, also when it is seen only later.
      asked.current.at = 0;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (focused.current) lookAgain();
      }, SETTLE_MS);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [scoring, lookAgain]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      lookAgain();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') lookAgain();
      });
      return () => {
        focused.current = false;
        subscription.remove();
      };
    }, [lookAgain]),
  );

  const days = useMemo(() => {
    const latest = (list: List | undefined, org?: MatchOrg): ListedMatch[] =>
      (list ? matchesOf(list, org) : []).map((match) => {
        const { fixture } = match;
        const state = states.get(fixture.id);
        const newer = state && list?.seen && state.revision > (list.seen[fixture.id] ?? -1);
        return newer ? { ...match, fixture: withState(fixture, state) } : match;
      });
    const listed = new Map<string, ListedMatch>();
    // The first that has a match counts.
    const all = [
      ...mine.flatMap((org) => latest(lists[org.id], org)),
      ...latest(lists[JOINED]),
      ...kept,
    ];
    for (const match of all) {
      if (!listed.has(match.fixture.id)) listed.set(match.fixture.id, match);
    }
    return groupMatches([...listed.values()], Date.now());
  }, [mine, lists, states, kept]);
  // That nothing was joined says nothing about the lists of the organisations.
  const times = Object.entries(lists)
    .filter(([id, { fixtures }]) => id !== JOINED || fixtures.length > 0 || mine.length === 0)
    .map(([, { at }]) => at);

  return {
    days,
    unsent,
    finished,
    problems,
    updatedAt: times.length > 0 ? Math.min(...times) : null,
    failed,
    broken: countBroken || listBroken,
    updating,
    refresh: () => void Promise.all([refreshProfile(), update(), count()]),
  };
}
