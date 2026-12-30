import type { ClockState, LocalEvent, Problem } from '@ss/scoring';
import type { SignOffRole } from '@ss/sdk';
import { matchMinute, type SportDefinition } from '@ss/sport-engine';
import type { Translator } from '@ss/i18n';
import { useMemo } from 'react';
import { useI18n } from '@/i18n';
import { CannotFinish, type Player, type Side } from './rules';
import type { MatchView } from './useMatch';

/** The texts of the reasons that a phone may be given; others get a general sentence. */
const REASONS = new Set([
  'fixtures.notPlayable',
  'fixtures.notFound',
  'fixtures.teamNotInFixture',
  'orgs.forbidden',
  'players.invalidPosition',
  'players.notFound',
  'results.drawNotAllowed',
  'results.duplicatePlayer',
  'results.eventNotFound',
  'results.invalid',
  'results.invalidPeriod',
  'results.playerNotInLineup',
  'results.playerRequired',
  'results.positionCannotScore',
  'results.positionRequired',
  'results.unknownAction',
  'scoring.eventRemoved',
  'scoring.finished',
  'scoring.invalid',
  'scoring.notFinished',
  'scoring.otherScore',
  'scoring.resultEntered',
]);

/** A reason in the middle of other sentences. */
export const sentence = (reason: string): string => reason.replace(/\.?$/, '.');

/** What an action is about; an event of the timeline has all of it. */
type Told = Pick<LocalEvent, 'type' | 'side' | 'playerId' | 'secondaryPlayerId' | 'position'> & {
  /** Null when the sport has no such time. */
  at: { minute: number; added: number } | null;
};

export interface Words {
  team(side: Side): string;
  /** "Dynamos 2, CAPS 1" */
  score: string;
  /** The same for another score than that of the match. */
  scoreOf(score: { home: number; away: number }): string;
  action(key: string): string;
  position(key: string): string;
  /** "9 Banda" */
  player(side: Side, playerId: string): string;
  /** The same for a player at hand. */
  numbered(player: Player): string;
  /** "Forward", or that they are on the bench; null when nothing is known. */
  place(player: Player): string | null;
  /** "9 Banda, Forward" */
  playerInPlace(player: Player): string;
  /** "45+2'" */
  minute(at: { minute: number; added: number }): string;
  /** "Goal, 9 Banda, 45+2', assist: 7 Moyo" */
  event(event: LocalEvent): string;
  period(period: number): string;
  /** "1st half", "1st half, paused" or "1st half ended" */
  clock(clock: ClockState): string;
  /** "Captain of Dynamos" */
  role(role: SignOffRole): string;
  /** Why the server refused something, by the key it gave. */
  reason(key: string): string;
  /** Why something was not saved. */
  failure(err: unknown): string;
  /** What the server refused. */
  problem(problem: Problem): string;
}

function periodName(t: Translator, { periods: { count } }: SportDefinition, period: number) {
  if (period > count) {
    return period === count + 1
      ? t('mobile.period.extra')
      : t('mobile.period.extraMore', { number: period - count });
  }
  if (count === 2) return t(period === 1 ? 'mobile.period.half1' : 'mobile.period.half2');
  return t(count === 4 ? 'mobile.period.quarter' : 'mobile.period.other', { number: period });
}

/** "1st half", "1st half, paused" or "1st half ended" */
export function clockWords(
  t: Translator,
  def: SportDefinition,
  { period: number, periodEnded, running }: Pick<ClockState, 'period' | 'periodEnded' | 'running'>,
): string {
  if (number === 0) return t('mobile.clock.notStarted');
  const period = periodName(t, def, number);
  if (periodEnded) return t('mobile.clock.ended', { period });
  return running ? period : t('mobile.clock.paused', { period });
}

/** An operation that the server refused may have a time that the sport does not have. */
function minuteOf(def: SportDefinition, at: { period?: number | null; clockMs: number }) {
  try {
    return matchMinute(def, at);
  } catch {
    return null;
  }
}

/** The match in words, for the screen and for a screen reader alike. */
export function useWords(view: Pick<MatchView, 'match' | 'pack' | 'def'>): Words {
  const { t } = useI18n();
  const { match, pack, def } = view;
  return useMemo<Words>(() => {
    const { fixture, squads, state } = pack;
    const shirts = new Map<string, string>();
    for (const side of ['home', 'away'] as const) {
      for (const p of squads[side]) {
        const own = match.lineups[side].find((e) => e.playerId === p.playerId);
        const number = own ? own.shirtNumber : p.shirtNumber;
        shirts.set(`${side} ${p.playerId}`, [number, p.name].filter((x) => x != null).join(' '));
      }
    }
    const tell = (e: Told): string => {
      const second = e.secondaryPlayerId && words.player(e.side, e.secondaryPlayerId);
      const substitution = def.actions.find((a) => a.key === e.type)?.substitution;
      return [
        words.action(e.type),
        e.playerId && words.player(e.side, e.playerId),
        e.at && words.minute(e.at),
        second && t(substitution ? 'mobile.live.on' : 'mobile.live.assist', { player: second }),
        e.position && words.position(e.position),
      ]
        .filter(Boolean)
        .join(', ');
    };
    const words: Words = {
      team: (side) => fixture[side].name,
      score: '',
      scoreOf: (score) =>
        t('mobile.live.score', {
          home: fixture.home.name,
          homeScore: score.home,
          away: fixture.away.name,
          awayScore: score.away,
        }),
      action(key) {
        const action = def.actions.find((a) => a.key === key);
        return action ? t(action.labelKey) : key;
      },
      position(key) {
        const position = def.positions.find((p) => p.key === key);
        return position ? t(position.labelKey) : key;
      },
      player: (side, id) => shirts.get(`${side} ${id}`) || t('mobile.player.unnamed'),
      numbered: ({ shirtNumber, name }) =>
        [shirtNumber, name || t('mobile.player.unnamed')].filter((x) => x !== null).join(' '),
      place({ on, position }) {
        if (!on) return t('mobile.lineups.bench');
        return position === null ? null : words.position(position);
      },
      playerInPlace: (player) =>
        [words.numbered(player), words.place(player)].filter(Boolean).join(', '),
      minute: ({ minute, added }) =>
        added > 0
          ? t('mobile.live.minuteAdded', { minute, added })
          : t('mobile.live.minute', { minute }),
      event: ({ minute, added, ...e }) => tell({ ...e, at: { minute, added } }),
      period: (period) => periodName(t, def, period),
      clock: (clock) => clockWords(t, def, clock),
      role: (role) =>
        role === 'REFEREE'
          ? t('mobile.signOff.referee')
          : t('mobile.signOff.captain', {
              team: words.team(role === 'HOME_CAPTAIN' ? 'home' : 'away'),
            }),
      reason: (key) => t(REASONS.has(key) ? key : 'mobile.problems.unknown'),
      failure: (err) =>
        err instanceof CannotFinish
          ? t('mobile.finish.notWithThis', { reason: sentence(words.reason(err.key)) })
          : t('mobile.live.unsaved'),
      problem({ op }) {
        const sideOf = (teamId: string): Side => (teamId === fixture.home.id ? 'home' : 'away');
        const told = (e: {
          type: string;
          teamId: string;
          playerId?: string | null;
          secondaryPlayerId?: string | null;
          position?: string | null;
          period?: number | null;
          clockMs: number;
        }) => {
          const side = sideOf(e.teamId);
          return t('mobile.live.actionFor', {
            team: words.team(side),
            action: tell({
              type: e.type,
              side,
              playerId: e.playerId ?? null,
              secondaryPlayerId: e.secondaryPlayerId ?? null,
              position: e.position ?? null,
              at: minuteOf(def, e),
            }),
          });
        };
        switch (op.kind) {
          case 'event':
            return told(op);
          case 'void': {
            const target = state.events.find((e) =>
              op.eventId === undefined ? e.clientId === op.eventOpId : e.id === op.eventId,
            );
            return target
              ? t('mobile.problems.undoOf', { action: told(target) })
              : t('mobile.problems.undo');
          }
          case 'lineup':
            return t('mobile.problems.lineup', { team: words.team(sideOf(op.teamId)) });
          case 'clock':
            return t('mobile.problems.clock', { period: words.period(op.period) });
          case 'finish':
            return t('mobile.problems.finish');
          case 'signOff':
            return t('mobile.problems.signOff');
        }
      },
    };
    words.score = words.scoreOf(match.score);
    return words;
  }, [t, match, pack, def]);
}
