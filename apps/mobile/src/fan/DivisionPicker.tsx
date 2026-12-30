import type { PublicCompetition } from '@ss/sdk';
import { useI18n } from '@/i18n';
import { Text } from '@/ui';
import { Pick } from './Pick';

export interface DivisionOption {
  id: string;
  competition: string;
  division: string;
  season: string;
  current: boolean;
}

/** Every division of every season, those of the current season first. */
export function divisionsOf(competitions: readonly PublicCompetition[]): DivisionOption[] {
  const all = competitions.flatMap(({ name: competition, seasons }) =>
    seasons.flatMap(({ name: season, current, divisions }) =>
      divisions.map(({ id, name: division }) => ({ id, competition, division, season, current })),
    ),
  );
  return [...all.filter(({ current }) => current), ...all.filter(({ current }) => !current)];
}

const ALL = '';

/** Chooses the season and division; null for all of them, where that is possible. */
export function DivisionPicker(props: {
  options: DivisionOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** All divisions can be chosen together. */
  all?: boolean;
}) {
  const { options, value, onChange, all = false } = props;
  const { t } = useI18n();
  const named = options.map(({ id, competition, division, season }) => ({
    key: id,
    label: t('mobile.org.divisionSeason', { competition, division, season }),
  }));
  if (named.length < 2) {
    // Nothing to choose from: it only says what is shown.
    const only = all ? undefined : named[0];
    return only ? (
      <Text kind="small" muted style={{ flex: 1, minWidth: 130 }}>
        {only.label}
      </Text>
    ) : null;
  }
  return (
    <Pick
      title={t('mobile.org.chooseTitle')}
      options={[...(all ? [{ key: ALL, label: t('mobile.org.allDivisions') }] : []), ...named]}
      value={value ?? ALL}
      onChange={(id) => onChange(id === ALL ? null : id)}
      basis={130}
    />
  );
}
