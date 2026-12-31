import 'server-only';
import { formatInZone } from '@ss/core';
import { periodName, type Translator } from '@ss/i18n';
import type { MatchFlag, MissingEntry, ScoringPack, SideKey } from '@ss/sdk';
import { matchMinute } from '@ss/sport-engine';
import { sportOf } from './sports';

/** Something to choose from, already translated. */
export interface Choice {
  value: string;
  label: string;
}

/** An action, and what else has to be known about it. */
export interface ActionChoice extends Choice {
  needsPlayer: boolean;
  /** Who gave the assist, or came on. */
  second: { label: string; needed: boolean } | null;
  setsPosition: boolean;
}

/** What the form asks to add a missing action, and how the flag fills it in. */
export interface MissingFields {
  actions: ActionChoice[];
  periods: Choice[];
  players: Choice[];
  positions: Choice[];
  filled: { type: string; period: string; minute: string; added: string };
}

/** What one team says about the entries of the other, in words. */
export interface FlagItem {
  id: string;
  /** "Dynamos says this is wrong: Goal, Farai Moyo, 6'" */
  text: string;
  note: string | null;
  /** How it ended, by whom and when; null while it is open. */
  ended: string | null;
  /** The team that is flagged. */
  team: string;
  /** Only when something is missing, and this version knows what. */
  missing: MissingFields | null;
  kind: 'wrong' | 'missing';
}

const OUTCOMES = {
  corrected: 'fixtures.flagCorrected',
  withdrawn: 'fixtures.flagWithdrawn',
  upheld: 'fixtures.flagUpheld',
  dismissed: 'fixtures.flagDismissed',
} as const satisfies Record<Exclude<MatchFlag['outcome'], 'open'>, string>;

/** The flags of a match, those that are open first. */
export function matchFlags(
  { fixture, squads, state }: ScoringPack,
  teams: Record<SideKey, string>,
  timezone: string,
  t: Translator,
): FlagItem[] {
  const sport = sportOf(fixture.sport);
  const people = [...squads.home, ...squads.away];
  const nameOf = (id: string | null) => people.find((p) => p.playerId === id)?.name;
  const actionOf = (key: string) => sport?.actions.find((action) => action.key === key);

  function tell(e: {
    type: string;
    playerId?: string | null;
    period: number | null;
    clockMs: number;
  }) {
    const { minute, added } = sport
      ? matchMinute(sport, e)
      : { minute: Math.floor(e.clockMs / 60_000) + 1, added: 0 };
    return [
      t(actionOf(e.type)?.labelKey ?? 'public.event'),
      nameOf(e.playerId ?? null),
      added > 0 ? t('public.minuteAdded', { minute, added }) : t('public.minute', { minute }),
    ]
      .filter(Boolean)
      .join(', ');
  }

  function fieldsOf(missing: MissingEntry, side: SideKey): MissingFields | null {
    if (!sport || !actionOf(missing.type)) return null;
    const { minute, added } = matchMinute(sport, missing);
    // Extra time only when there was some.
    const periods = Math.max(sport.periods.count, state.period ?? 0, missing.period);
    // Without a lineup the server takes nobody anyway, but says why.
    const inLineup = new Set(state.lineups[side].map((entry) => entry.playerId));
    const second = {
      assist: { label: t('mobile.edit.assist'), needed: false },
      subOn: { label: t('mobile.edit.comesOn'), needed: true },
    };
    return {
      players: squads[side]
        .filter((p) => inLineup.size === 0 || inLineup.has(p.playerId))
        .map((p) => ({ value: p.playerId, label: p.name })),
      actions: sport.actions.map((action) => ({
        value: action.key,
        label: t(action.labelKey),
        needsPlayer: action.requiresPlayer || action.substitution === true,
        second: action.secondary && second[action.secondary],
        setsPosition: action.setsPosition === true,
      })),
      periods: Array.from({ length: periods }, (_, i) => ({
        value: String(i + 1),
        label: periodName(t, sport, i + 1),
      })),
      positions: sport.positions.map((p) => ({ value: p.key, label: t(p.labelKey) })),
      filled: {
        type: missing.type,
        period: String(missing.period),
        minute: String(minute),
        added: added > 0 ? String(added) : '',
      },
    };
  }

  const items = state.flags.map((flag): FlagItem => {
    const { id, bySide, about, missing, note, outcome, decidedBy, decidedAt } = flag;
    const other = bySide === 'home' ? 'away' : 'home';
    const event = missing ?? state.events.find((e) => e.id === about);
    return {
      id,
      kind: missing ? 'missing' : 'wrong',
      text: t(missing ? 'fixtures.flagMissing' : 'fixtures.flagWrong', {
        team: teams[bySide],
        other: teams[other],
        action: event ? tell(event) : t('public.event'),
      }),
      note,
      ended:
        outcome === 'open'
          ? null
          : [
              t(OUTCOMES[outcome]),
              decidedBy,
              decidedAt && formatInZone(new Date(decidedAt), timezone),
            ]
              .filter(Boolean)
              .join(' · '),
      team: teams[other],
      missing: missing && fieldsOf(missing, other),
    };
  });
  return [...items.filter((f) => f.ended === null), ...items.filter((f) => f.ended !== null)];
}
