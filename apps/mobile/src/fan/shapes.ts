import type { PublicFixture } from '@ss/sdk';
import { kindOf, type Kind } from './keys';

/**
 * Whether something is an answer of the public API as far as the pages depend on it. A public
 * Wi-Fi can answer with a page of its own, and what the phone kept can be damaged.
 */

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const isText = (value: unknown): value is string => typeof value === 'string';
const listOf = (value: unknown, check: (item: Fields) => boolean): boolean =>
  Array.isArray(value) && value.every((item) => isObject(item) && check(item));

const isTeam = (value: unknown): boolean =>
  isObject(value) && isText(value.id) && isText(value.name);

export const isFixture = (value: unknown): value is PublicFixture =>
  isObject(value) &&
  isText(value.id) &&
  isTeam(value.home) &&
  isTeam(value.away) &&
  isText(value.status) &&
  isText(value.kickoffAt) &&
  !Number.isNaN(Date.parse(value.kickoffAt)) &&
  typeof value.revision === 'number';

const isLineups = (value: unknown): boolean =>
  value === null ||
  (isObject(value) && listOf(value.home, () => true) && listOf(value.away, () => true));

/** What a match has besides its fixture. */
export const isDetail = (value: unknown): boolean =>
  isObject(value) &&
  isLineups(value.lineups) &&
  listOf(value.timeline, (e) => isText(e.type) && (e.side === 'home' || e.side === 'away'));

const SHAPES: Record<Kind, (value: Fields) => boolean> = {
  site: (v) => isText(v.slug) && isText(v.name) && isText(v.timezone),
  competitions: (v) =>
    listOf(
      v,
      (c) =>
        isText(c.id) &&
        isText(c.name) &&
        listOf(c.seasons, (s) => isText(s.id) && listOf(s.divisions, (d) => isText(d.id))),
    ),
  fixtures: (v) => listOf(v.items, isFixture),
  match: (v) => isFixture(v) && isDetail(v) && listOf((v as Fields).pastMeetings, isFixture),
  standings: (v) =>
    isObject(v.division) &&
    listOf(v.columns, (c) => isText(c.key) && isText(c.labelKey)) &&
    listOf(v.teams, isTeam) &&
    listOf(v.adjustments, () => true) &&
    (v.tables === null ||
      (isObject(v.tables) &&
        [v.tables.overall, v.tables.home, v.tables.away].every((table) =>
          listOf(table, (row) => isText(row.teamId) && isObject(row.values)),
        ))),
  leaders: (v) =>
    listOf(
      v.boards,
      (b) => isText(b.labelKey) && listOf(b.rows, (r) => isTeam(r.player) && isTeam(r.team)),
    ),
  team: (v) =>
    isTeam(v) &&
    listOf(v.divisions, (d) => isText(d.id)) &&
    (v.squad === null || listOf(v.squad, (m) => isTeam(m.player))),
  news: (v) => listOf(v.items, (p) => isText(p.slug) && isText(p.title) && isText(p.publishedAt)),
  post: (v) => isText(v.title) && isText(v.body) && isText(v.publishedAt),
};

/** Whether `value` can be kept and shown under `key`. */
export const fits = (key: string, value: unknown): boolean =>
  isObject(value) && SHAPES[kindOf(key)](value);
