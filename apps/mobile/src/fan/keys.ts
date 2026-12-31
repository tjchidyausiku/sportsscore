import type { PublicFixturesQuery } from '@ss/sdk';

/**
 * The name under which an answer of the public API is kept: `kind/slug/…`. Only checked slugs
 * and ids go into it (see ids.ts).
 */
export type Kind =
  | 'site'
  | 'competitions'
  | 'fixtures'
  | 'match'
  | 'standings'
  | 'leaders'
  | 'team'
  | 'news'
  | 'post';

/** Those that can name players. */
export const NAMING: readonly Kind[] = ['match', 'leaders', 'team'];

export const kindOf = (key: string): Kind => key.split('/')[0] as Kind;
export const slugOf = (key: string): string => key.split('/')[1] ?? '';

export type Filter = { teamId: string } | { divisionId: string } | Record<string, never>;
export type ListView = 'upcoming' | 'results';

const nameOf = (filter: Filter): string =>
  'teamId' in filter
    ? `team.${filter.teamId}`
    : 'divisionId' in filter
      ? `division.${filter.divisionId}`
      : 'all';

export const keys = {
  site: (slug: string) => `site/${slug}`,
  competitions: (slug: string) => `competitions/${slug}`,
  match: (slug: string, id: string) => `match/${slug}/${id}`,
  /** The first page of a list. */
  fixtures: (slug: string, filter: Filter, view: ListView) =>
    `fixtures/${slug}/${nameOf(filter)}/${view}`,
  /** As much of all matches as one answer can hold, for somebody who follows many teams. */
  many: (slug: string, view: ListView) => `fixtures/${slug}/many/${view}`,
  standings: (slug: string, divisionId: string) => `standings/${slug}/${divisionId}`,
  leaders: (slug: string, divisionId: string) => `leaders/${slug}/${divisionId}`,
  team: (slug: string, id: string) => `team/${slug}/${id}`,
  news: (slug: string) => `news/${slug}`,
  post: (slug: string, postSlug: string) => `post/${slug}/${postSlug}`,
};

/** The most that one answer holds. */
export const MANY: PublicFixturesQuery = { limit: 100 };
