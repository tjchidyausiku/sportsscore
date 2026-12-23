import 'server-only';
import type { ApiClient, CompetitionView, DivisionView, FixtureView, SeasonView } from '@ss/sdk';
import { orLogin, orMissing } from './guard';

/** A season with its competition. Unknown or foreign season ids are not-found. */
export async function loadSeason(
  api: ApiClient,
  locale: string,
  orgId: string,
  seasonId: string,
): Promise<{ season: SeasonView; competition: CompetitionView }> {
  const season = await orMissing(locale, () => api.competitions.getSeason(orgId, seasonId));
  const competition = await orLogin(locale, () =>
    api.competitions.get(orgId, season.competitionId),
  );
  return { season, competition };
}

/** A division with its season and competition. Unknown or foreign division ids are not-found. */
export async function loadDivision(
  api: ApiClient,
  locale: string,
  orgId: string,
  divisionId: string,
): Promise<{ division: DivisionView; season: SeasonView; competition: CompetitionView }> {
  const division = await orMissing(locale, () => api.competitions.getDivision(orgId, divisionId));
  const { season, competition } = await loadSeason(api, locale, orgId, division.seasonId);
  return { division, season, competition };
}

const PAGE_SIZE = 100;

/**
 * Every fixture of a division, following the API's cursor to the end. The
 * fixtures page groups by round, so a partial list would show a round as
 * complete while the rest of it sat on the next page.
 */
export async function allFixtures(
  api: ApiClient,
  locale: string,
  orgId: string,
  divisionId: string,
): Promise<FixtureView[]> {
  const fixtures: FixtureView[] = [];
  let cursor: string | undefined;
  do {
    const after = cursor;
    const page = await orLogin(locale, () =>
      api.fixtures.list(orgId, divisionId, { limit: PAGE_SIZE, cursor: after }),
    );
    fixtures.push(...page.items);
    if (page.nextCursor !== null && page.nextCursor === cursor) {
      throw new Error('The fixtures cursor did not advance');
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return fixtures;
}
