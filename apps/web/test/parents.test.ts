import type { OrgType, OrgWithRoles, Role } from '@ss/sdk';
import { describe, expect, it } from 'vitest';
import { attachableParents, parentsForType } from '../lib/parents';

function org(id: string, type: OrgType, roles: Role[]): OrgWithRoles {
  return {
    id,
    type,
    roles,
    teamIds: [],
    name: id,
    slug: id,
    countryCode: 'ZW',
    parentId: null,
    logoUrl: null,
    primaryColor: null,
    defaultLocale: 'en',
    timezone: 'Africa/Harare',
    createdAt: '2026-12-21T00:00:00.000Z',
  };
}

const ORGS = [
  org('fed-owner', 'FEDERATION', ['OWNER']),
  org('fed-admin', 'FEDERATION', ['LEAGUE_ADMIN']),
  org('fed-fan', 'FEDERATION', ['FAN']),
  org('league-owner', 'LEAGUE', ['OWNER']),
  org('league-admin', 'LEAGUE', ['LEAGUE_ADMIN', 'FAN']),
  org('league-scorer', 'LEAGUE', ['SCORER']),
  org('club-owner', 'CLUB', ['OWNER']),
];

describe('attachableParents', () => {
  it('keeps leagues where the user is OWNER/LEAGUE_ADMIN and federations where OWNER', () => {
    expect(attachableParents(ORGS).map((o) => o.id)).toEqual([
      'fed-owner',
      'league-owner',
      'league-admin',
    ]);
  });
});

describe('parentsForType', () => {
  const parents = attachableParents(ORGS);
  it('a club may hang under a league or a federation', () => {
    expect(parentsForType('CLUB', parents).map((o) => o.id)).toEqual([
      'fed-owner',
      'league-owner',
      'league-admin',
    ]);
  });
  it('a league may hang under a federation only', () => {
    expect(parentsForType('LEAGUE', parents).map((o) => o.id)).toEqual(['fed-owner']);
  });
  it('a federation is always top level', () => {
    expect(parentsForType('FEDERATION', parents)).toEqual([]);
  });
});
