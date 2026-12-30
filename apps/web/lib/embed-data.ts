import 'server-only';
import type { PublicFixture, PublicSite, PublicStandings, PublicTeamRef } from '@ss/sdk';
import { isWidget } from './embed';
import { findItem, findSite, siteApi } from './public-api';
import { allDivisions, currentDivisions, type DivisionChoice } from './site-divisions';

type SiteApi = ReturnType<typeof siteApi>;

/** The query parameters of a widget, as they came: a repeated one is a list. */
export interface WidgetQuery {
  division?: string | string[];
  team?: string | string[];
}

export type WidgetData = {
  site: PublicSite;
  /** What the widget is limited to, if anything. */
  division: DivisionChoice | null;
  team: PublicTeamRef | null;
  /** All teams of the site when there is a `team`: another may have its name. */
  teams: PublicTeamRef[];
} & (
  | { widget: 'table'; standings: PublicStandings | null }
  | { widget: 'fixtures' | 'results'; fixtures: PublicFixture[] }
  | { widget: 'countdown'; next: PublicFixture | null }
  /** `live`: these are being played now; otherwise it is the latest result, if any. */
  | { widget: 'scoreboard'; live: boolean; fixtures: PublicFixture[] }
);

const LIST = 10;
/** Matches to come, and those still on, are read in pages this large, and no more than this many. */
const PAGE = 100;
const MAX_PAGES = 5;

interface Filter {
  divisionId?: string;
  teamId?: string;
}

/** Pages of matches from the start of today, and those live since before, oldest first, until `done` with one. */
async function eachUpcoming(
  api: SiteApi,
  filter: Filter,
  done: (page: PublicFixture[]) => boolean,
): Promise<void> {
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await api.fixtures({ view: 'upcoming', ...filter, cursor, limit: PAGE });
    if (done(page.items) || !page.nextCursor) return;
    cursor = page.nextCursor;
  }
}

const kicksOffLater = ({ kickoffAt }: PublicFixture) => Date.parse(kickoffAt) > Date.now();

/** The upcoming list also has matches that are called off, or under way. */
async function nextMatch(api: SiteApi, filter: Filter): Promise<PublicFixture | null> {
  let next: PublicFixture | null = null;
  await eachUpcoming(api, filter, (page) => {
    next = page.find((f) => f.status === 'SCHEDULED' && kicksOffLater(f)) ?? null;
    return next !== null;
  });
  return next;
}

async function liveMatches(api: SiteApi, filter: Filter): Promise<PublicFixture[]> {
  const live: PublicFixture[] = [];
  await eachUpcoming(api, filter, (page) => {
    live.push(...page.filter((f) => f.status === 'LIVE'));
    return page.some(kicksOffLater);
  });
  return live;
}

async function load(
  slug: string,
  widget: string,
  { division: divisionId, team: teamId }: WidgetQuery,
): Promise<WidgetData | null> {
  if (!isWidget(widget)) return null;
  // An empty or repeated id is a mistake in the code: showing something else would hide it.
  if (typeof divisionId === 'object' || typeof teamId === 'object') return null;
  if (divisionId === '' || teamId === '') return null;
  // A table can't be limited to a team.
  if (widget === 'table' && teamId !== undefined) return null;

  const site = await findSite(slug);
  if (!site) return null;
  const api = siteApi(slug);
  const [competitions, teams] = await Promise.all([
    divisionId !== undefined || widget === 'table' ? api.competitions() : [],
    teamId !== undefined ? api.teams() : [],
  ]);
  const division = allDivisions(competitions).find((d) => d.division.id === divisionId) ?? null;
  const team = teams.find((candidate) => candidate.id === teamId) ?? null;
  if ((divisionId !== undefined && !division) || (teamId !== undefined && !team)) return null;

  const base = { site, division, team, teams };
  const filter = { divisionId, teamId };
  switch (widget) {
    case 'table': {
      const id = (division ?? currentDivisions(competitions)[0])?.division.id;
      return { ...base, widget, standings: id ? await api.standings(id) : null };
    }
    case 'fixtures':
    case 'results': {
      const view = widget === 'results' ? 'results' : 'upcoming';
      const { items } = await api.fixtures({ view, ...filter, limit: LIST });
      return { ...base, widget, fixtures: items };
    }
    case 'countdown':
      return { ...base, widget, next: await nextMatch(api, filter) };
    case 'scoreboard': {
      const live = await liveMatches(api, filter);
      if (live.length > 0) return { ...base, widget, live: true, fixtures: live };
      const { items } = await api.fixtures({ view: 'results', ...filter, limit: 1 });
      return { ...base, widget, live: false, fixtures: items };
    }
  }
}

/**
 * Everything a widget shows, or null when there is no such widget, public site,
 * division or team. Throws when the API fails. Middleware asks first, to answer
 * with the right status; the page then gets the same remembered answers.
 */
export function loadWidget(
  slug: string,
  widget: string,
  query: WidgetQuery,
): Promise<WidgetData | null> {
  return findItem(load(slug, widget, query));
}
