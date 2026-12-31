import type { Role } from '@ss/sdk';
import { describe, expect, it } from 'vitest';
import { canEditSquad, canSeePeople } from '../lib/workspace';

const org = (roles: Role[], teamIds: string[] = []) => ({ roles, teamIds });

describe('canEditSquad', () => {
  it('lets admins and scorers edit every squad', () => {
    for (const role of ['OWNER', 'LEAGUE_ADMIN', 'CLUB_ADMIN', 'SCORER'] as const) {
      expect(canEditSquad(org([role]), 't1')).toBe(true);
      expect(canEditSquad(org(['TEAM_MANAGER', role], ['t2']), 't1')).toBe(true);
    }
  });

  it('lets a team manager edit the squads of linked teams only', () => {
    expect(canEditSquad(org(['TEAM_MANAGER'], ['t1']), 't1')).toBe(true);
    expect(canEditSquad(org(['TEAM_MANAGER'], ['t1']), 't2')).toBe(false);
    expect(canEditSquad(org(['TEAM_MANAGER']), 't1')).toBe(false);
  });

  it('lets nobody else edit one, linked or not', () => {
    for (const role of ['TEAM_SCORER', 'REFEREE', 'PLAYER', 'FAN'] as const) {
      expect(canEditSquad(org([role], ['t1']), 't1')).toBe(false);
    }
  });
});

describe('canSeePeople', () => {
  it('is for those who invite', () => {
    expect(canSeePeople(['CLUB_ADMIN'])).toBe(true);
    expect(canSeePeople(['TEAM_MANAGER', 'TEAM_SCORER', 'SCORER', 'FAN'])).toBe(false);
  });
});
