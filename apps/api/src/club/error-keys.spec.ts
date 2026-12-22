import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import en from '../../../../packages/i18n/src/locales/en.json';

const KEY = /^[a-z]+(\.[A-Za-z]+)+$/;
const SOURCES = ['club', 'sports', 'competitions'].flatMap((dir) =>
  readdirSync(join(__dirname, '..', dir))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== 'dto.ts')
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
      'fixtures.notEnoughTeams',
      'fixtures.teamNotInDivision',
      'fixtures.sameTeam',
      'fixtures.invalidDate',
      'fixtures.invalidCursor',
      'fixtures.useResultEndpoint',
      'fixtures.invalidStatus',
      'fixtures.statusChanged',
    ]) {
      expect(keys).toContain(k);
    }
  });

  it.each([...keys])('%s matches the key pattern and exists in en.json', (key) => {
    expect(key).toMatch(KEY);
    expect(Object.keys(en)).toContain(key);
  });
});
