import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import en from '../../../../packages/i18n/src/locales/en.json';

const KEY = /^[a-z]+(\.[A-Za-z]+)+$/;
const SOURCES = ['club', 'sports'].flatMap((dir) =>
  readdirSync(join(__dirname, '..', dir))
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== 'dto.ts')
    .map((f) => readFileSync(join(__dirname, '..', dir, f), 'utf8')),
);

describe('club and sports error keys', () => {
  const keys = new Set(
    SOURCES.flatMap((src) =>
      [...src.matchAll(/(?:message: |const [A-Z_]+ = |notFound\()'([^']+)'/g)].map(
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
    ]) {
      expect(keys).toContain(k);
    }
  });

  it.each([...keys])('%s matches the key pattern and exists in en.json', (key) => {
    expect(key).toMatch(KEY);
    expect(Object.keys(en)).toContain(key);
  });
});
