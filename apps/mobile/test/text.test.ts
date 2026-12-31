import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FixtureStatus, OrgType, PublicVerification, TeamGender } from '@ss/sdk';
import type { MissingWhat } from '@/fan/Missing';
import type { MatchDay } from '@/scoring/matches';
import { SPORTS } from '@ss/sports';
import { statsOf } from '@/scoring/report';
import { createTranslator, resetMissingKeyWarnings } from '@ss/i18n';

const STATUSES: Record<FixtureStatus, true> = {
  SCHEDULED: true,
  LIVE: true,
  COMPLETED: true,
  POSTPONED: true,
  CANCELLED: true,
  ABANDONED: true,
};
const ORGS: Record<OrgType, true> = { LEAGUE: true, CLUB: true, FEDERATION: true };
const GENDERS: Record<TeamGender, true> = { MEN: true, WOMEN: true, MIXED: true, OPEN: true };
const MISSING: Record<MissingWhat, true> = {
  link: true,
  org: true,
  match: true,
  team: true,
  post: true,
};
const DAYS: Record<Exclude<MatchDay['when'], 'date'>, true> = {
  today: true,
  tomorrow: true,
  yesterday: true,
};
const VERIFICATIONS: Record<PublicVerification, true> = { provisional: true, confirmed: true };
/** What can follow the start of a key. The types keep these complete. */
const BUILT: Record<string, string[]> = {
  'fixtures.status.': Object.keys(STATUSES),
  'mobile.matches.': Object.keys(DAYS),
  'mobile.missing.': Object.keys(MISSING),
  'orgs.type.': Object.keys(ORGS),
  'public.': Object.keys(VERIFICATIONS),
  'teams.gender.': Object.keys(GENDERS),
  'mobile.stat.': SPORTS.list().flatMap(statsOf),
};

/** Every key that the app names must have a text. */
it('has a text for every key', () => {
  const root = join(__dirname, '..');
  const files = ['app', 'src'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(root, dir, name)),
  );
  const code = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  const areas =
    'mobile|auth|common|errors|orgs|fixtures|players|results|scoring|public|standings|teams';
  const keys = new Set(
    [...code.matchAll(new RegExp(`'((?:${areas})\\.[\\w.]+)'`, 'g'))].map((m) => m[1] as string),
  );
  // Keys that are put together from a value.
  for (const [, start = ''] of code.matchAll(new RegExp(`\`((?:${areas})\\.[\\w.]*)\\$\\{`, 'g'))) {
    const ends = BUILT[start];
    if (!ends) throw new Error(`Name the values that can follow ${start} in this test`);
    for (const end of ends) keys.add(start + end);
  }
  expect(keys.size).toBeGreaterThan(40);
  resetMissingKeyWarnings();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const t = createTranslator('en');
  // Names of files, not of texts.
  for (const file of ['scoring.db', 'public.png']) keys.delete(file);
  for (const key of keys) t(key);
  expect(warn.mock.calls).toEqual([]);
  warn.mockRestore();
});
