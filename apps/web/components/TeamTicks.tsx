import { createTranslator, type Locale } from '@ss/i18n';

export interface TeamChoice {
  id: string;
  name: string;
  detail: string;
  /** Ticked when the form is first shown. */
  entered: boolean;
  archived: boolean;
}

interface Props {
  locale: Locale;
  teams: TeamChoice[];
  /** The posted ticks of a refused save; they replace `entered`. */
  ticked?: string[];
}

/** A checkbox for each team, posted as `teamId`. */
export function TeamTicks({ locale, teams, ticked }: Props) {
  const t = createTranslator(locale);
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {teams.map((team) => (
        <li key={team.id}>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="teamId"
              value={team.id}
              defaultChecked={ticked?.includes(team.id) ?? team.entered}
            />
            {team.name} <span className="text-slate-500">{team.detail}</span>
            {team.archived && (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                {t('common.archived')}
              </span>
            )}
          </label>
        </li>
      ))}
    </ul>
  );
}
