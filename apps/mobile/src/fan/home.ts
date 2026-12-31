import type { PublicCompetition, PublicFixture, PublicMatch, PublicSite } from '@ss/sdk';
import { localParts } from '@ss/core';
import type { Known } from './book';
import type { FanData } from './data';
import { keys, type Filter, type ListView } from './keys';
import { plan, type Targets } from './plan';
import { FORGOTTEN_MS } from './useLive';

/** So many of the next matches and of the results show, and at least one of each team. */
const SHOWN = 10;
/** Each asks for one request more, for what one list of an organisation does not reach. */
export const MOST_SINGLE = 10;

export interface HomeMatch extends Known {
  site: PublicSite;
}
export interface HomeSection {
  key: 'live' | 'today' | 'next' | 'results';
  matches: HomeMatch[];
}

/** The key of a list of Home: everything of a site is a longer list than its own page has. */
export const homeKey = (slug: string, filter: Filter, view: ListView): string =>
  Object.keys(filter).length === 0 ? keys.many(slug, view) : keys.fixtures(slug, filter, view);

export const competitionsOf = (data: FanData, slug: string): PublicCompetition[] =>
  data.entry<PublicCompetition[]>(keys.competitions(slug)).data ?? [];

const itemsOf = (data: FanData, key: string): PublicFixture[] =>
  data.entry<{ items: PublicFixture[] }>(key).data?.items ?? [];

/** What is followed in a list of everything that ends too early to have a match of it. */
export function unseen(
  data: FanData,
  slug: string,
  targets: Targets,
  now: number,
): { filters: Filter[]; matches: string[] } {
  const { filters, each } = plan(targets, competitionsOf(data, slug), new Date(now));
  const lists = filters.flatMap((filter) =>
    (['upcoming', 'results'] as const).flatMap((view) =>
      itemsOf(data, homeKey(slug, filter, view)),
    ),
  );
  const key = keys.many(slug, 'upcoming');
  const { data: whole } = data.entry<{ items: PublicFixture[]; nextCursor: string | null }>(key);
  const short = filters.some((f) => Object.keys(f).length === 0) && whole?.nextCursor != null;
  return {
    filters: short
      ? each
          .filter(({ has }) => !whole.items.some(has))
          .slice(0, MOST_SINGLE)
          .map(({ filter }) => filter)
      : [],
    matches: targets.fixtures.filter((id) => !lists.some((f) => f.id === id)),
  };
}

/** The keys of all that Home shows of a site, as far as it is known now. */
export function keysOf(data: FanData, slug: string, targets: Targets, now: number): string[] {
  const { filters } = plan(targets, competitionsOf(data, slug), new Date(now));
  const more = unseen(data, slug, targets, now);
  return [
    keys.site(slug),
    ...(targets.competitions.length > 0 ? [keys.competitions(slug)] : []),
    ...filters.flatMap((filter) => [
      homeKey(slug, filter, 'upcoming'),
      homeKey(slug, filter, 'results'),
    ]),
    ...more.filters.map((filter) => keys.fixtures(slug, filter, 'upcoming')),
    ...more.matches.map((id) => keys.match(slug, id)),
  ];
}

const kickoff = ({ fixture }: Known): number => Date.parse(fixture.kickoffAt);

/** The first ones, and the first of each team or division that is followed. */
function pick(
  matches: HomeMatch[],
  sites: ReadonlyMap<string, Targets>,
  now: number,
  data: FanData,
) {
  const chosen = new Set(matches.slice(0, SHOWN));
  for (const [slug, targets] of sites) {
    const own = matches.filter((m) => m.site.slug === slug);
    for (const { has } of plan(targets, competitionsOf(data, slug), new Date(now)).each) {
      const first = own.find(({ fixture }) => has(fixture));
      if (first) chosen.add(first);
    }
  }
  return matches.filter((match) => chosen.has(match));
}

/** What Home shows, from what the app knows: every match once, whoever of it is followed. */
export function homeSections(
  data: FanData,
  sites: ReadonlyMap<string, Targets>,
  now: number,
): HomeSection[] {
  const all = new Map<string, HomeMatch>();
  for (const [slug, targets] of sites) {
    const site = data.entry<PublicSite>(keys.site(slug)).data;
    if (!site) continue;
    const { wants } = plan(targets, competitionsOf(data, slug), new Date(now));
    for (const key of keysOf(data, slug, targets, now)) {
      const match = key.startsWith('match/') ? data.entry<PublicMatch>(key).data : null;
      const items = key.startsWith('fixtures/') ? itemsOf(data, key) : match ? [match] : [];
      for (const item of items) {
        if (wants(item)) all.set(item.id, { ...data.newest(item), site });
      }
    }
  }
  const dateOf = (site: PublicSite, at: number): string => {
    try {
      return localParts(new Date(at), site.timezone).date;
    } catch {
      return new Date(at).toISOString().slice(0, 10);
    }
  };
  const sections: Record<HomeSection['key'], HomeMatch[]> = {
    live: [],
    today: [],
    next: [],
    results: [],
  };
  for (const match of [...all.values()].sort((a, b) => kickoff(a) - kickoff(b))) {
    const { status } = match.fixture;
    const at = kickoff(match);
    const [day, today] = [dateOf(match.site, at), dateOf(match.site, now)];
    if (status === 'COMPLETED') sections.results.push(match);
    else if (status === 'LIVE' && now - at < FORGOTTEN_MS) sections.live.push(match);
    else if (day === today) sections.today.push(match);
    else if (day > today) sections.next.push(match);
    // From the last time there was a connection. What became of it is not known.
    else sections.results.push(match);
  }
  sections.next = pick(sections.next, sites, now, data);
  sections.results = pick(sections.results.reverse(), sites, now, data);
  return (['live', 'today', 'next', 'results'] as const)
    .map((key) => ({ key, matches: sections[key] }))
    .filter(({ matches }) => matches.length > 0);
}
