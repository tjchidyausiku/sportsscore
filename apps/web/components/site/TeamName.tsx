import type { PublicTeamRef } from '@ss/sdk';
import { Crest } from './Crest';

/** A team's crest and name. Long names wrap. `label` replaces the name where two teams share it. */
export function TeamName({
  team,
  label,
}: {
  team: Pick<PublicTeamRef, 'name' | 'logoUrl'>;
  label?: string;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Crest name={team.name} logoUrl={team.logoUrl} className="h-7 w-7 text-[0.65rem]" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{label ?? team.name}</span>
    </span>
  );
}
