import type { Translator } from '@ss/i18n';
import type {
  PublicFixture,
  PublicLineupEntry,
  PublicPlayer,
  PublicTeamRef,
  PublicTimelineEvent,
} from '@ss/sdk';
import { clockWords } from '@/scoring/words';
import { sportOf, type Known } from './book';

/** A match nobody started is waited for so long after its kickoff. */
const WAIT_MS = 2 * 60 * 60_000;

/** The text of a key that the API gave: it can be newer than this app. */
export function word(t: Translator, key: string | null, otherwise: string): string {
  if (key === null) return otherwise;
  const text = t(key);
  return text === key ? otherwise : text;
}

/** The score as it stands, or as it ended; null before there is one. */
export function scoreOf(fixture: PublicFixture): { home: number; away: number } | null {
  const { live, homeResult, awayResult } = fixture;
  if (live) return { home: live.home, away: live.away };
  return homeResult && awayResult ? { home: homeResult.score, away: awayResult.score } : null;
}

export const versus = (t: Translator, { home, away }: PublicFixture): string =>
  t('fixtures.versus', { home: home.name, away: away.name });

/** "Dynamos 2, CAPS 1" */
export function scoreWords(t: Translator, fixture: PublicFixture): string | null {
  const score = scoreOf(fixture);
  return (
    score &&
    t('mobile.live.score', {
      home: fixture.home.name,
      homeScore: score.home,
      away: fixture.away.name,
      awayScore: score.away,
    })
  );
}

/** What there is to say about a match besides its time and score; null when those say it all. */
export function statusWords(t: Translator, fixture: PublicFixture, now: number): string | null {
  const { status, kickoffAt } = fixture;
  if (status === 'COMPLETED') return null;
  if (status !== 'SCHEDULED') return word(t, `fixtures.status.${status}`, status);
  return now - Date.parse(kickoffAt) > WAIT_MS ? t('mobile.fixture.awaiting') : null;
}

/** "2nd half", "1st half ended"; null when nobody keeps the clock. */
export function periodWords(t: Translator, { fixture, clock }: Known): string | null {
  const def = sportOf(fixture.sport);
  return def && clock ? clockWords(t, def, clock) : null;
}

/** "9 Tino Banda", "Number 9" for somebody who is not named, else "Player". */
export function playerWords(
  t: Translator,
  player: PublicPlayer | null,
  shirtNumber: number | null,
): string {
  if (player) return [shirtNumber, player.name].filter((x) => x !== null).join(' ');
  return shirtNumber === null
    ? t('public.player')
    : t('mobile.fixture.shirt', { number: shirtNumber });
}

export function positionWords(t: Translator, sport: string, position: string | null) {
  if (position === null) return null;
  const found = sportOf(sport)?.positions.find(({ key }) => key === position);
  return word(t, found?.labelKey ?? null, position);
}

/**
 * "Goal, 9 Tino Banda, 45+2', assist: 7 Farai Moyo". An event names nobody when nobody was
 * recorded or when the player may not be named; the API does not say which, nor the number.
 */
export function eventWords(
  t: Translator,
  sport: string,
  event: PublicTimelineEvent,
  lineup: readonly PublicLineupEntry[],
): string {
  const { type, labelKey, minute, added, player, secondaryPlayer } = event;
  const action = sportOf(sport)?.actions.find(({ key }) => key === type);
  const name = (who: PublicPlayer | null) => {
    const entry = who && lineup.find((e) => e.player?.id === who.id);
    return playerWords(t, who, entry?.shirtNumber ?? null);
  };
  const second = action?.substitution
    ? t('mobile.live.on', { player: name(secondaryPlayer) })
    : secondaryPlayer && t('mobile.live.assist', { player: name(secondaryPlayer) });
  return [
    word(t, labelKey, t('mobile.fixture.event')),
    (player || action?.requiresPlayer) && name(player),
    added > 0
      ? t('mobile.live.minuteAdded', { minute, added })
      : t('mobile.live.minute', { minute }),
    second,
  ]
    .filter(Boolean)
    .join(', ');
}

type NamedTeam = Pick<PublicTeamRef, 'name' | 'gender' | 'ageGroup'>;

/** What tells two teams of one name apart: "Men · U19". */
export const teamDetail = (t: Translator, { gender, ageGroup }: NamedTeam): string =>
  [word(t, `teams.gender.${gender}`, ''), ageGroup].filter(Boolean).join(' · ');

/** The name, with its detail when another team of the list has that name. */
export function teamLabel(t: Translator, team: NamedTeam, teams: readonly NamedTeam[]): string {
  if (teams.filter(({ name }) => name === team.name).length < 2) return team.name;
  return t('teams.nameWithDetail', { name: team.name, detail: teamDetail(t, team) });
}
