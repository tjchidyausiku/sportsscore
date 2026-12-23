import type { TenantTx } from './common';

/** Whether a team's stored age group means it has one: blank is none. */
export function isAgeGroup(ageGroup: string): boolean {
  return ageGroup.trim() !== '';
}

/**
 * Updates the Team row, which takes its row lock until the transaction ends, and
 * returns its age group; null when there is no such team in this org. Whoever links
 * players to a team, or changes its age group, takes this lock first, so that each
 * sees what the other committed. Lock order: Division rows by id or the Season row,
 * then the Fixture row, then the Team row, then Player rows by id.
 */
export async function lockTeamAgeGroup(tx: TenantTx, teamId: string): Promise<string | null> {
  await tx.team.updateMany({ where: { id: teamId }, data: { updatedAt: new Date() } });
  const team = await tx.team.findUnique({ where: { id: teamId }, select: { ageGroup: true } });
  return team && team.ageGroup;
}

/**
 * Marks players who are or were linked to an age-group team, so that public pages
 * never name them without a date of birth, even when the rows that link them are
 * gone (see `isPubliclyNamed`). Nothing clears the mark. One row at a time by id:
 * two transactions that mark the same players cannot block each other for ever.
 */
async function markPlayers(tx: TenantTx, playerIds: readonly string[]): Promise<void> {
  const unmarked = await tx.player.findMany({
    where: { id: { in: [...new Set(playerIds)] }, wasInAgeGroupTeam: false },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const { id } of unmarked) {
    await tx.player.update({ where: { id }, data: { wasInAgeGroupTeam: true } });
  }
}

/**
 * Call it in the transaction that adds players to a squad, lineup or event of a
 * team, before their rows are written: it takes the team's lock.
 */
export async function markIfAgeGroup(
  tx: TenantTx,
  teamId: string,
  playerIds: readonly string[],
): Promise<void> {
  const ageGroup = await lockTeamAgeGroup(tx, teamId);
  if (ageGroup !== null && isAgeGroup(ageGroup)) await markPlayers(tx, playerIds);
}

/** Marks everyone in any squad, lineup or event (voided ones too) of the team. */
export async function markLinkedPlayers(tx: TenantTx, teamId: string): Promise<void> {
  const members = await tx.squadMember.findMany({ where: { teamId }, select: { playerId: true } });
  const entries = await tx.lineupEntry.findMany({ where: { teamId }, select: { playerId: true } });
  const events = await tx.matchEvent.findMany({
    where: { teamId },
    select: { playerId: true, secondaryPlayerId: true },
  });
  const ids = [
    ...[...members, ...entries].map((row) => row.playerId),
    ...events.flatMap((e) => [e.playerId, e.secondaryPlayerId]),
  ];
  await markPlayers(
    tx,
    ids.filter((id) => id !== null),
  );
}
