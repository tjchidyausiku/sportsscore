import type { PublicTeamRef } from '@ss/sdk';
import { Crest } from './Crest';

/**
 * A team's crest and name. Long names wrap. `label` replaces the name where two
 * teams share it. `href` makes the name a link: not every team has a page.
 */
export function TeamName({
  team,
  label,
  href,
}: {
  team: Pick<PublicTeamRef, 'name' | 'logoUrl'>;
  label?: string;
  href?: string;
}) {
  const name = label ?? team.name;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Crest name={team.name} logoUrl={team.logoUrl} className="h-7 w-7 text-[0.65rem]" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {href ? (
          <a
            href={href}
            className="underline decoration-slate-300 underline-offset-4 hover:decoration-current"
          >
            {name}
          </a>
        ) : (
          name
        )}
      </span>
    </span>
  );
}
