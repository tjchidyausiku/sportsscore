import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import en from '../../../../packages/i18n/src/locales/en.json';

const KEY = /^[a-z]+(\.[A-Za-z]+)+$/;
const SOURCES = [
  'club',
  'sports',
  'competitions',
  'devices',
  'live',
  'matches',
  'officials',
  'orgs',
  'sites',
  'media',
  'public',
  'scoring',
].flatMap((dir) =>
  readdirSync(join(__dirname, '..', dir))
    .filter((f) => f.endsWith('.ts') && !/^dto\.ts$|\.(spec|decorator)\.ts$/.test(f))
    .map((f) => readFileSync(join(__dirname, '..', dir, f), 'utf8')),
);

describe('club, sports and competitions error keys', () => {
  const keys = new Set(
    SOURCES.flatMap((src) =>
      [...src.matchAll(/(?:message: |const [A-Z_]+ = |notFound\(|invalid\()'([^']+)'/g)].map(
        (m) => m[1] ?? '',
      ),
    ),
  );

  it('finds the expected keys', () => {
    for (const k of [
      'sports.unknown',
      'venues.notFound',
      'venues.inUse',
      'venues.invalidCoordinates',
      'teams.notFound',
      'teams.duplicate',
      'players.notFound',
      'members.lastOwner',
      'orgs.teamsNotForRole',
      'players.invalidCursor',
      'players.invalidDateOfBirth',
      'competitions.notFound',
      'seasons.notFound',
      'seasons.invalidDates',
      'seasons.duplicate',
      'seasons.invalidTableConfig',
      'equations.invalid',
      'divisions.notFound',
      'divisions.duplicate',
      'divisions.duplicateTeams',
      'divisions.teamHasFixtures',
      'teams.wrongSport',
      'teams.archived',
      'players.archived',
      'players.invalidPosition',
      'players.duplicateInSquad',
      'fixtures.notFound',
      'fixtures.alreadyGenerated',
      'fixtures.haveResults',
      'fixtures.notEnoughTeams',
      'fixtures.teamNotInDivision',
      'fixtures.sameTeam',
      'fixtures.invalidDate',
      'fixtures.invalidCursor',
      'fixtures.invalidView',
      'fixtures.invalidLimit',
      'fixtures.invalidWatch',
      'fixtures.tooManyWatched',
      'fixtures.useResultEndpoint',
      'fixtures.invalidStatus',
      'fixtures.statusChanged',
      'fixtures.notPlayable',
      'fixtures.teamNotInFixture',
      'results.invalid',
      'results.drawNotAllowed',
      'results.notEntered',
      'results.eventNotFound',
      'results.unknownAction',
      'results.playerRequired',
      'results.duplicatePlayer',
      'standings.invalidColumn',
      'standings.teamNotInDivision',
      'media.invalidImage',
      'media.tooLarge',
      'media.unsupportedType',
      'media.notFound',
      'sites.notFound',
      'rate.limited',
      'devices.unauthorized',
      'news.notFound',
      'news.duplicate',
      'news.invalidCursor',
      'news.invalidLimit',
      'officials.notFound',
      'officials.duplicateRole',
      'scoring.refereeFirst',
      'scoring.finished',
      'scoring.invalid',
      'scoring.invalidRange',
      'scoring.notFinished',
      'scoring.resultEntered',
      'scoring.teamForbidden',
    ]) {
      expect(keys).toContain(k);
    }
  });

  it.each([...keys])('%s matches the key pattern and exists in en.json', (key) => {
    expect(key).toMatch(KEY);
    expect(Object.keys(en)).toContain(key);
  });
});

describe('engine match error keys', () => {
  const engine = readFileSync(
    join(__dirname, '../../../../packages/sport-engine/src/match.ts'),
    'utf8',
  );
  const keys = [...engine.matchAll(/new MatchError\('([^']+)'\)/g)].map((m) => m[1] ?? '');

  it('finds them', () => {
    expect(keys).toEqual(expect.arrayContaining(['results.playerNotInLineup']));
  });

  it.each([...new Set(keys)])('%s matches the key pattern and exists in en.json', (key) => {
    expect(key).toMatch(KEY);
    expect(Object.keys(en)).toContain(key);
  });
});
