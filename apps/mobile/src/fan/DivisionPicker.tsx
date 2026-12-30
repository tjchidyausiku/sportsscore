import type { PublicCompetition } from '@ss/sdk';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Button, ListRow, Sheet, Text } from '@/ui';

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
  const [open, setOpen] = useState(false);
  const nameOf = ({ competition, division, season }: DivisionOption) =>
    t('mobile.org.divisionSeason', { competition, division, season });
  const chosen = options.find(({ id }) => id === value);
  const name = chosen ? nameOf(chosen) : t('mobile.org.allDivisions');
  // Nothing to choose from: it only says what is shown.
  if (options.length < 2) return chosen ? <Text muted>{name}</Text> : null;
  const row = (id: string | null, title: string) => (
    <ListRow
      key={id ?? 'all'}
      title={title}
      checked={id === value}
      onPress={() => {
        setOpen(false);
        onChange(id);
      }}
    />
  );
  return (
    <View>
      <Button
        kind="secondary"
        label={name}
        accessibilityLabel={t('mobile.org.choose', { name })}
        onPress={() => setOpen(true)}
      />
      {open && (
        <Sheet title={t('mobile.org.chooseTitle')} onClose={() => setOpen(false)}>
          <View accessibilityRole="radiogroup">
            {all && row(null, t('mobile.org.allDivisions'))}
            {options.map((option) => row(option.id, nameOf(option)))}
          </View>
          <Button kind="secondary" label={t('common.cancel')} onPress={() => setOpen(false)} />
        </Sheet>
      )}
    </View>
  );
}
