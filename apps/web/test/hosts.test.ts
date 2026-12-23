import { RESERVED_SLUGS } from '@ss/core';
import { describe, expect, it } from 'vitest';
import { parseHost } from '../lib/hosts';

const PROD = { webHost: 'app.sportsscore.app', siteDomain: 'sportsscore.app' };
const LOCAL = { webHost: 'localhost:3000', siteDomain: 'localhost:3000' };
const site = (slug: string) => ({ kind: 'site', slug });
const app = { kind: 'app' };
const none = { kind: 'none' };

describe('parseHost', () => {
  it.each(['harare.sportsscore.app', 'HARARE.SportsScore.app.', 'harare.sportsscore.app:443'])(
    '%s is a site',
    (host) => expect(parseHost(host, PROD)).toEqual(site('harare')),
  );

  it.each([
    'app.sportsscore.app',
    'APP.sportsscore.app.:443',
    'sportsscore.app',
    '127.0.0.1:3000',
    null,
    '',
    'harare.sportsscore.app.evil.com',
    'evilsportsscore.app',
  ])('%j is the workspace', (host) => expect(parseHost(host, PROD)).toEqual(app));

  it.each(RESERVED_SLUGS.filter((word) => word !== 'app'))('the reserved word %s is nobody', (w) =>
    expect(parseHost(`${w}.sportsscore.app`, PROD)).toEqual(none),
  );

  it.each([
    'a.b.sportsscore.app',
    '-x.sportsscore.app',
    'xn--a.sportsscore.app',
    '.sportsscore.app',
    'ab.sportsscore.app',
    'harare%00.sportsscore.app',
    'one.sportsscore.app, two.sportsscore.app',
  ])('%s is nobody', (host) => expect(parseHost(host, PROD)).toEqual(none));

  it.each(['[::1]:3000', '[::1]', '::1', '[', ':', ':::', '..', 'a b', '%', '\u0000'])(
    'does not throw on %j',
    (host) => expect(parseHost(host, PROD)).toEqual(app),
  );

  it('works when the workspace and the sites share a domain', () => {
    expect(parseHost('localhost:3000', LOCAL)).toEqual(app);
    expect(parseHost('harare.localhost:3000', LOCAL)).toEqual(site('harare'));
    expect(parseHost('harare.localhost', LOCAL)).toEqual(site('harare'));
    expect(parseHost('harare.localhost:abc', LOCAL)).toEqual(site('harare'));
    expect(parseHost('[::1]:3000', { webHost: '[::1]:3000', siteDomain: 'localhost' })).toEqual(
      app,
    );
  });

  it('keeps the workspace on its own host even if that could be a slug', () => {
    const cfg = { webHost: 'clubs.sportsscore.app', siteDomain: 'sportsscore.app' };
    expect(parseHost('clubs.sportsscore.app', cfg)).toEqual(app);
    expect(parseHost('www.sportsscore.app', cfg)).toEqual(none);
  });
});
