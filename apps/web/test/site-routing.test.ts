import { describe, expect, it } from 'vitest';
import { siteText } from '../lib/i18n';
import { initials } from '../lib/initials';
import { isInternalPath } from '../lib/site-routing';

describe('isInternalPath', () => {
  it.each([
    '/site',
    '/site/harare',
    '/embed/harare/table',
    '/SITE/harare',
    '/%73ite/harare',
    '/%2Fsite%2Fharare',
    '//site//harare',
    '/\\site\\harare',
    '/site/%E0%A4%A',
    '/site/harare/calendar.ics',
  ])('%s is internal', (path) => expect(isInternalPath(path)).toBe(true));

  it.each(['/', '/en/orgs/1/site', '/sites', '/embed.js', '/media/site', '/%E0%A4%A'])(
    '%s is not',
    (path) => expect(isInternalPath(path)).toBe(false),
  );
});

describe('siteText', () => {
  it("speaks the site's language, or English when we don't have it", () => {
    expect(siteText({ defaultLocale: 'sn' }).locale).toBe('sn');
    expect(siteText({ defaultLocale: 'sn' }).t('auth.login')).toBe('Pinda');
    expect(siteText({ defaultLocale: 'fr' }).locale).toBe('en');
  });
});

describe('initials', () => {
  it.each([
    ['Highlanders FC', 'HF'],
    ['dynamos', 'D'],
    ['St. Mary’s High School', 'SM'],
    ['Élan 2nd', 'É2'],
    ['</script><script>alert(1)</script>', 'SS'],
    ['***', ''],
  ])('%s: %s', (name, short) => expect(initials(name)).toBe(short));
});
