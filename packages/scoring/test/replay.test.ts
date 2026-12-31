import type { ScoringOp, ScoringState, SideKey, SyncInput } from '@ss/sdk';
import { SPORTS } from '@ss/sports';
import type { SportDefinition } from '@ss/sport-engine';
import { describe, expect, it } from 'vitest';
import {
  openStore,
  project,
  syncMatch,
  type LocalMatch,
  type NewOp,
  type StoredPack,
} from '../src';
import { phoneClock, readTwoPhones } from './fixtures';
import { openDb } from './sqlite';

/**
 * Matches that the real server had from two phones: see
 * apps/api/test/scoring-recordings.e2e-spec.ts. Each team's phone records its own side.
 */
describe.each(['football', 'rugby', 'netball', 'basketball'])('two phones: %s', (sport) => {
  const { packs, phoneAheadMs, batches, orders } = readTwoPhones(sport);
  const def = SPORTS.get(sport) as SportDefinition;
  const SIDES = ['home', 'away'] as const;

  const received = (side: SideKey, state: ScoringState): StoredPack => ({
    ...packs[side],
    state,
    orgId: 'org',
    serverAheadMs: -phoneAheadMs[side],
  });
  const phone = (side: SideKey, own: readonly ScoringOp[] = []) => ({
    deviceId: `${side}-phone`,
    sides: null,
    localClock: null,
    own,
  });
  /** The match without what depends on whose phone shows it. */
  const shared = (side: SideKey, m: LocalMatch) => {
    const { timeline, clock, flags, record, ...rest } = m;
    return {
      ...rest,
      // Only the server works out the hash.
      record: { ...record, hash: null },
      flagsFor: null,
      clock: { ...clock, anchorAt: clock.anchorAt - phoneAheadMs[side] },
      timeline: timeline.map(({ mine: _, sent: __, eventId: ___, ...e }) => e),
      // Who ended a flag is only known from the server, and so are its ids.
      flags: flags.map(({ flagId: _, sent: __, decidedBy: ___, about, ...f }) => ({
        ...f,
        about: about?.opId ?? null,
      })),
    };
  };
  /** Without the order in which the actions arrived. */
  const anyOrder = ({ timeline, ...rest }: ReturnType<typeof shared>) => ({
    ...rest,
    timeline: timeline.map(({ seq: _, ...e }) => e),
  });

  it.each(orders)('$name: two phones and the server show the same match', async ({ sent }) => {
    const open = async (side: SideKey) => {
      const ids: string[] = [];
      const time = phoneClock((sent[0]?.sentAt as number) - 1);
      const store = await openStore(openDb(), {
        now: time.now,
        newId: () => ids.shift() as string,
      });
      const start = packs[side];
      const at = Date.parse(start.state.serverNow) + phoneAheadMs[side];
      await store.savePack(side, 'org', start, { sentAt: at, receivedAt: at });
      return { ids, time, store };
    };
    const phones = { home: await open('home'), away: await open('away') };
    const show = async (side: SideKey) => {
      const { store } = phones[side];
      const pending = await store.pending('fixture');
      const pack = (await store.pack('fixture', side)) as StoredPack;
      return project(def, pack, pending, await store.problems('fixture'), phone(side, pending));
    };

    for (const { batch, sentAt, results, state } of sent) {
      const { phone: side, ops } = batches[batch] as (typeof batches)[number];
      const { store, time, ids } = phones[side];
      time.at = sentAt;
      ids.push(...ops.map((op) => op.opId));
      await store.addAll(side, 'fixture', ops.map(({ opId: _, ...op }) => op) as NewOp[]);
      const requests: SyncInput[] = [];
      const api = {
        scoring: {
          sync: async (_: string, __: string, input: SyncInput) => {
            requests.push(input);
            return { results, state };
          },
        },
      };
      const { deviceId } = phone(side);
      const input = { store, api, deviceId, fixtureId: 'fixture', userId: side, now: time.now };
      expect(await syncMatch(input)).toBe('synced');
      expect(requests).toEqual([{ deviceId, sentAt, ops }]);
      // From here on this phone shows what the server has.
      const server = project(def, received(side, state), [], [], phone(side));
      expect(await show(side)).toEqual(server);
      expect(server.score).toEqual({ home: state.homeScore, away: state.awayScore });
    }

    const last = sent.at(-1) as (typeof sent)[number];
    for (const side of SIDES) {
      const { store } = phones[side];
      const at = last.sentAt - phoneAheadMs[batches[last.batch]?.phone as SideKey];
      const times = { sentAt: at + phoneAheadMs[side], receivedAt: at + phoneAheadMs[side] };
      await store.savePack(side, 'org', { ...packs[side], state: last.state }, times);
      expect(await store.problems('fixture')).toEqual([]);
    }
    const [home, away] = [await show('home'), await show('away')];
    expect(shared('home', home)).toEqual(shared('away', away));
    expect(home.timeline.map((e) => e.mine)).toEqual(home.timeline.map((e) => e.side === 'home'));
    expect(away.timeline.map((e) => e.mine)).toEqual(away.timeline.map((e) => e.side === 'away'));
  });

  it.each(orders)('$name: what waits shows as the server will have it', ({ sent }) => {
    for (const side of SIDES) {
      const isOwn = (i: number) => batches[sent[i]?.batch as number]?.phone === side;
      const opsOf = (from: number, to: number): ScoringOp[] =>
        sent
          .slice(from, to + 1)
          .flatMap((s, i) => (isOwn(from + i) ? (batches[s.batch]?.ops as ScoringOp[]) : []));
      const states = [packs[side].state, ...sent.map((s) => s.state)];
      // `from` is the last thing that the phone heard; all of its own up to `to` waits.
      for (let from = -1; from < sent.length; from++) {
        for (let to = from + 1; to < sent.length; to++) {
          const heard = received(side, states[from + 1] as ScoringState);
          const own = opsOf(from + 1, to);
          const mine = project(def, heard, own, [], phone(side, own));
          const server = project(
            def,
            received(side, states[to + 1] as ScoringState),
            [],
            [],
            phone(side),
          );
          const where = `${side}: ${from} to ${to}`;
          const ownEvents = (m: LocalMatch) =>
            anyOrder(shared(side, m)).timeline.filter((e) => e.side === side);
          expect(ownEvents(mine), where).toEqual(ownEvents(server));
          expect(mine.score[side], where).toBe(server.score[side]);
          expect(mine.lineups[side], where).toEqual(server.lineups[side]);
          // Only the home phone raises any, and only about what it has heard of.
          const raised = (m: LocalMatch) => m.flags.map((f) => f.opId);
          const hasHeard = own.every(
            (op) =>
              op.kind !== 'flag' ||
              !op.about ||
              heard.state.events.some((e) => e.clientId === op.about?.eventOpId),
          );
          if (side === 'home' && hasHeard) expect(raised(mine), where).toEqual(raised(server));
          // Nothing of the other phone came in between: then it is all the same.
          const alone = sent.every((_, i) => i <= from || i > to || isOwn(i));
          if (alone) {
            // Who has what is as the server last said, until it answers.
            const { seats, clockPhone } = mine;
            expect(shared(side, mine), where).toEqual({
              ...shared(side, server),
              seats,
              clockPhone,
            });
          }
        }
      }
    }
  });

  it('ends in the same match in both orders of arrival, with the official result', () => {
    const ends = orders.map(({ sent, result }) => {
      const m = project(def, received('home', sent.at(-1)?.state as ScoringState), []);
      expect(m.official).toEqual({ home: result.home.score, away: result.away.score });
      expect(m.summary?.home).toEqual(result.home);
      expect(m.summary?.away).toEqual(result.away);
      return anyOrder(shared('home', m));
    });
    expect(ends[0]).toEqual(ends[1]);
    expect(orders[0]?.result).toEqual(orders[1]?.result);
  });
});
