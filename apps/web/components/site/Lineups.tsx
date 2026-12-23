import type { Translator } from '@ss/i18n';
import type { PublicLineupEntry, PublicMatch } from '@ss/sdk';
import { positionName } from '@/lib/sport-text';

function Players({
  entries,
  sport,
  t,
}: {
  entries: PublicLineupEntry[];
  sport: string;
  t: Translator;
}) {
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {entries.map((entry, i) => (
        // Entries carry no id, and never change order on a page.
        <li key={i} className="flex items-baseline gap-3 py-1.5">
          <span className="w-7 shrink-0 text-right font-semibold tabular-nums">
            {entry.shirtNumber !== null && (
              <>
                <span className="sr-only">{t('public.shirt')} </span>
                {entry.shirtNumber}
              </>
            )}
          </span>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {entry.player?.name ?? t('public.player')}
          </span>
          {entry.position && (
            <span className="shrink-0 text-xs text-slate-600">
              {positionName(sport, entry.position, t)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Both teams' lineups. A player without a name is just "Player": the page never says why. */
export function Lineups({
  lineups,
  home,
  away,
  sport,
  t,
}: {
  lineups: NonNullable<PublicMatch['lineups']>;
  /** The teams' names as shown. */
  home: string;
  away: string;
  sport: string;
  t: Translator;
}) {
  const side = (name: string, entries: PublicLineupEntry[]) => {
    const starters = entries.filter((e) => e.starter);
    const bench = entries.filter((e) => !e.starter);
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <h3 className="font-semibold [overflow-wrap:anywhere]">{name}</h3>
        {entries.length === 0 && <p className="text-sm text-slate-600">{t('public.noLineup')}</p>}
        {starters.length > 0 && <Players entries={starters} sport={sport} t={t} />}
        {bench.length > 0 && (
          <>
            <h4 className="pt-1 text-sm font-semibold text-slate-600">{t('public.substitutes')}</h4>
            <Players entries={bench} sport={sport} t={t} />
          </>
        )}
      </div>
    );
  };
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      {side(home, lineups.home)}
      {side(away, lineups.away)}
    </div>
  );
}
