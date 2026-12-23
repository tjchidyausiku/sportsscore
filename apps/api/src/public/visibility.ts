import { localParts } from '@ss/core';
import type { PublicSiteCtx } from './public-site.guard';
import type { NamePlayer, PublicPlayer } from './views';

const ADULT_AGE = 18;

/**
 * Whether a player may be named on public pages. This is the only place that
 * decides it. Never while the organisation does not show players, for a player it
 * hides, or before their 18th birthday. Without a date of birth, only when the
 * player was never in an age-group team. `today` is YYYY-MM-DD in the
 * organisation's timezone.
 */
export function isPubliclyNamed(
  player: { dateOfBirth: Date | null; hiddenFromPublic: boolean },
  ctx: { showPlayers: boolean; inAgeGroupTeam: boolean; today: string },
): boolean {
  if (!ctx.showPlayers || player.hiddenFromPublic) return false;
  if (player.dateOfBirth === null) return !ctx.inAgeGroupTeam;
  return ageOn(player.dateOfBirth, ctx.today) >= ADULT_AGE;
}

/** Full years, by calendar date. Someone born on 29 February ages on 1 March in other years. */
function ageOn(born: Date, today: string): number {
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  const bornMonth = born.getUTCMonth() + 1;
  const hadBirthday = month > bornMonth || (month === bornMonth && day >= born.getUTCDate());
  return year - born.getUTCFullYear() - (hadBirthday ? 0 : 1);
}

/**
 * Loads the players of one response, and returns how to show each by id. Every
 * public response gets its players here: for one who may not be named it gives
 * null, so that not even the id leaves the API.
 */
export async function loadPublicPlayers(
  site: PublicSiteCtx,
  playerIds: readonly (string | null)[],
): Promise<NamePlayer> {
  const ids = [...new Set(playerIds.filter((id) => id !== null))];
  if (ids.length === 0) return () => null;

  const [players, memberships] = await Promise.all([
    site.db.player.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
        dateOfBirth: true,
        hiddenFromPublic: true,
      },
    }),
    // Any season and any team, archived or not.
    site.db.squadMember.findMany({
      where: { playerId: { in: ids }, team: { ageGroup: { not: '' } } },
      select: { playerId: true, team: { select: { ageGroup: true } } },
    }),
  ]);
  const inAgeGroup = new Set(
    memberships.filter((m) => m.team.ageGroup.trim() !== '').map((m) => m.playerId),
  );
  const { date: today } = localParts(new Date(), site.timezone);

  const named = new Map<string, PublicPlayer>();
  for (const p of players) {
    const inAgeGroupTeam = inAgeGroup.has(p.id);
    if (!isPubliclyNamed(p, { showPlayers: site.showPlayers, inAgeGroupTeam, today })) continue;
    named.set(p.id, { id: p.id, name: p.displayName || `${p.firstName} ${p.lastName}` });
  }
  return (id) => (id === null ? null : (named.get(id) ?? null));
}
