import type { OrgType, Role } from '@ss/db';
import {
  ADMIN_ROLES,
  LINEUP_ROLES,
  RESULT_ROLES,
  canGrantRole,
  roleFitsOrgType,
} from './role-grants';
import * as sdk from '../../../../packages/sdk/src/types';

describe('canGrantRole', () => {
  it('lets an OWNER grant any role, including OWNER', () => {
    expect(canGrantRole(['OWNER'], 'OWNER')).toBe(true);
    expect(canGrantRole(['OWNER'], 'LEAGUE_ADMIN')).toBe(true);
    expect(canGrantRole(['OWNER'], 'FAN')).toBe(true);
  });

  it('never lets a non-OWNER grant OWNER', () => {
    expect(canGrantRole(['LEAGUE_ADMIN'], 'OWNER')).toBe(false);
    expect(canGrantRole(['CLUB_ADMIN'], 'OWNER')).toBe(false);
  });

  it('stops admins granting a role above their own', () => {
    expect(canGrantRole(['CLUB_ADMIN'], 'LEAGUE_ADMIN')).toBe(false);
    expect(canGrantRole(['CLUB_ADMIN'], 'CLUB_ADMIN')).toBe(true);
    expect(canGrantRole(['CLUB_ADMIN'], 'SCORER')).toBe(true);
    expect(canGrantRole(['LEAGUE_ADMIN'], 'LEAGUE_ADMIN')).toBe(true);
    expect(canGrantRole(['LEAGUE_ADMIN'], 'CLUB_ADMIN')).toBe(true);
  });

  it('uses the highest of several roles', () => {
    expect(canGrantRole(['SCORER', 'CLUB_ADMIN'], 'TEAM_MANAGER')).toBe(true);
    expect(canGrantRole(['SCORER', 'OWNER'], 'OWNER')).toBe(true);
  });

  it('lets no non-admin role grant anything', () => {
    expect(canGrantRole(['SCORER'], 'FAN')).toBe(false);
    expect(canGrantRole(['TEAM_MANAGER'], 'PLAYER')).toBe(false);
    expect(canGrantRole([], 'FAN')).toBe(false);
  });
});

describe('roleFitsOrgType', () => {
  it.each<[Role, OrgType, boolean]>([
    ['LEAGUE_ADMIN', 'LEAGUE', true],
    ['LEAGUE_ADMIN', 'FEDERATION', true],
    ['LEAGUE_ADMIN', 'CLUB', false],
    ['CLUB_ADMIN', 'CLUB', true],
    ['CLUB_ADMIN', 'LEAGUE', false],
    ['CLUB_ADMIN', 'FEDERATION', false],
    ['OWNER', 'CLUB', true],
    ['OWNER', 'FEDERATION', true],
    ['SCORER', 'LEAGUE', true],
    ['FAN', 'CLUB', true],
  ])('%s in a %s -> %s', (role, type, expected) => {
    expect(roleFitsOrgType(role, type)).toBe(expected);
  });
});

describe('role sets', () => {
  it('ADMIN_ROLES = OWNER, LEAGUE_ADMIN, CLUB_ADMIN', () => {
    expect([...ADMIN_ROLES].sort()).toEqual(['CLUB_ADMIN', 'LEAGUE_ADMIN', 'OWNER']);
  });

  it('RESULT_ROLES = ADMIN_ROLES + SCORER', () => {
    expect([...RESULT_ROLES].sort()).toEqual([...ADMIN_ROLES, 'SCORER'].sort());
  });

  it('LINEUP_ROLES = ADMIN_ROLES + TEAM_MANAGER + SCORER', () => {
    expect([...LINEUP_ROLES].sort()).toEqual([...ADMIN_ROLES, 'SCORER', 'TEAM_MANAGER'].sort());
  });

  // The web shows controls by the SDK's copies, so they must not drift from the API's.
  it.each([
    ['ADMIN_ROLES', sdk.ADMIN_ROLES, ADMIN_ROLES],
    ['RESULT_ROLES', sdk.RESULT_ROLES, RESULT_ROLES],
    ['LINEUP_ROLES', sdk.LINEUP_ROLES, LINEUP_ROLES],
  ] as const)('%s is the same in @ss/sdk', (_name, inSdk, inApi) => {
    expect([...inSdk].sort()).toEqual([...inApi].sort());
  });
});
