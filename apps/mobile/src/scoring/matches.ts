import { localParts } from '@ss/core';
import { SCORING_ROLES, type OrgWithRoles, type ScoringFixture, type ScoringState } from '@ss/sdk';

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far the list looks back and ahead. */
const LIST_DAYS = 7;

/** What a match shows of its organisation, which may be one that the user has left. */
export type MatchOrg = Pick<OrgWithRoles, 'id' | 'name' | 'timezone'>;

export interface ListedMatch {
  org: MatchOrg;
  fixture: ScoringFixture;
  /** With a code: the organisation may be none of the user's. */
  joined?: boolean;
}

export interface MatchDay {
  when: 'today' | 'tomorrow' | 'yesterday' | 'date';
  /** YYYY-MM-DD, in the organisation's timezone. */
  date: string;
  data: ListedMatch[];
}

/** The organisations whose matches the user may open. */
export const scoringOrgs = (orgs: readonly OrgWithRoles[]): OrgWithRoles[] =>
  orgs.filter((org) =>
    org.roles.some((role) => (SCORING_ROLES as readonly string[]).includes(role)),
  );

/** `date` (YYYY-MM-DD) moved by a number of days. */
const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The days to ask the API for. */
export function listRange(org: MatchOrg, now: number): { from: string; to: string } {
  const { date } = localParts(new Date(now), org.timezone);
  return { from: addDays(date, -LIST_DAYS), to: addDays(date, LIST_DAYS) };
}

/** How many days `date` is after `today`; both YYYY-MM-DD. */
export const daysAfter = (date: string, today: string): number =>
  Math.round((Date.parse(date) - Date.parse(today)) / DAY_MS);

export const wordFor = (days: number): MatchDay['when'] =>
  days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : 'date';

/** Today first, then the days to come, then past days with the latest first. */
export function groupMatches(matches: readonly ListedMatch[], now: number): MatchDay[] {
  const days = new Map<string, MatchDay & { order: number }>();
  /** By timezone. */
  const todays = new Map<string, string>();
  const byKickoff = [...matches].sort(
    (a, b) => Date.parse(a.fixture.kickoffAt) - Date.parse(b.fixture.kickoffAt),
  );
  for (const match of byKickoff) {
    const { timezone } = match.org;
    const today = todays.get(timezone) ?? localParts(new Date(now), timezone).date;
    todays.set(timezone, today);
    const { date } = localParts(new Date(match.fixture.kickoffAt), timezone);
    const away = daysAfter(date, today);
    const when = wordFor(away);
    // Organisations in two timezones can disagree about which day is today.
    const key = `${when} ${date}`;
    const day = days.get(key) ?? { when, date, data: [], order: away >= 0 ? away : 1e6 - away };
    day.data.push(match);
    days.set(key, day);
  }
  return [...days.values()]
    .sort((a, b) => a.order - b.order)
    .map(({ when, date, data }) => ({ when, date, data }));
}

/** The match with the status and the result of a newer answer about it. */
export function withState(fixture: ScoringFixture, state: ScoringState): ScoringFixture {
  const { status, resultSource, officialScore: official } = state;
  return {
    ...fixture,
    status,
    resultSource,
    homeResult: official && { score: official.home },
    awayResult: official && { score: official.away },
  };
}

/** Whether to keep the match for use without a signal, before anybody opens it. */
export function isNear({ status, kickoffAt }: ScoringFixture, now: number): boolean {
  if (status === 'LIVE') return true;
  const until = Date.parse(kickoffAt) - now;
  // One that is late, or whose kick-off nobody logged yet, is as near as one to come.
  return status === 'SCHEDULED' && until <= DAY_MS && until > -DAY_MS;
}
