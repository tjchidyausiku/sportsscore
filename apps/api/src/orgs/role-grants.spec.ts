import { canGrantRole } from './role-grants';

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
