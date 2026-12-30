import 'server-only';
import type { EventView, ScoringPack } from '@ss/sdk';
import { matchMinute, periodOf } from '@ss/sport-engine';
import type { TimelineItem } from '@/components/site/Timeline';
import { sportOf } from './sports';

/**
 * Everything logged in a match, corrected events included, in the order of play: stoppage
 * time of one half comes before the next half, whenever it was logged.
 */
export function matchEvents({ fixture, squads, state }: ScoringPack): TimelineItem[] {
  const sport = sportOf(fixture.sport);
  const names = new Map([...squads.home, ...squads.away].map((p) => [p.playerId, p.name]));
  const player = (id: string | null) => {
    const name = id === null ? undefined : names.get(id);
    return id !== null && name !== undefined ? { id, name } : null;
  };
  const period = (e: EventView) => e.period ?? (sport ? periodOf(sport, e.clockMs) : 1);
  return [...state.events]
    .sort((a, b) => period(a) - period(b) || a.clockMs - b.clockMs || a.seq - b.seq)
    .map((e) => ({
      type: e.type,
      labelKey: sport?.actions.find((action) => action.key === e.type)?.labelKey ?? null,
      side: e.teamId === fixture.home.id ? 'home' : 'away',
      ...(sport ? matchMinute(sport, e) : { minute: Math.floor(e.clockMs / 60_000) + 1, added: 0 }),
      player: player(e.playerId),
      secondaryPlayer: player(e.secondaryPlayerId),
      corrected: e.voided,
    }));
}
