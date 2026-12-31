import type { Role } from '@ss/db';
import type { TenantTx } from '../club/common';
import { mayActFor, teamAccessOf } from './team-access';

const linkedTo = (...teamIds: string[]) => {
  const findMany = jest.fn(async () => teamIds.map((teamId) => ({ teamId })));
  return { findMany, db: { teamAssignment: { findMany } } as unknown as TenantTx };
};

describe('teamAccessOf', () => {
  it.each<Role>(['OWNER', 'LEAGUE_ADMIN', 'CLUB_ADMIN', 'SCORER'])(
    'lets a %s act for every team, also with a team role',
    async (role) => {
      const { db } = linkedTo('t1');
      for (const roles of [[role], ['TEAM_SCORER', role]] as Role[][]) {
        const access = await teamAccessOf(db, 'u1', roles);
        expect(access).toEqual({ all: true });
        expect(mayActFor(access, 'any')).toBe(true);
      }
    },
  );

  it.each<Role>(['TEAM_MANAGER', 'TEAM_SCORER'])('limits a %s to linked teams', async (role) => {
    const { db, findMany } = linkedTo('t1', 't2');
    const access = await teamAccessOf(db, 'u1', ['FAN', role]);
    expect(access).toEqual({ all: false, teamIds: new Set(['t1', 't2']) });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u1' } }));
    expect(mayActFor(access, 't1')).toBe(true);
    expect(mayActFor(access, 't3')).toBe(false);
  });

  it('gives no team to anyone else, whatever links are left', async () => {
    const { db } = linkedTo('t1');
    for (const roles of [[], ['FAN'], ['REFEREE', 'PLAYER']] as Role[][]) {
      expect(mayActFor(await teamAccessOf(db, 'u1', roles), 't1')).toBe(false);
    }
  });
});
