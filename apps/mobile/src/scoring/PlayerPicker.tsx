import type { ReactNode } from 'react';
import { useI18n } from '@/i18n';
import { Banner, Button, ListRow, Sheet, Text } from '@/ui';
import type { Player } from './rules';
import type { Words } from './words';

export interface PlayerPickerProps {
  title: string;
  text?: string;
  /** Only those who can be chosen. */
  players: readonly Player[];
  words: Words;
  onPick: (playerId: string) => void;
  /** Offers to go on without a player, under this name. */
  none?: { label: string; onPress: () => void };
  /** In place of the players when there are none. */
  empty: { text: string; action?: { label: string; onPress: () => void } };
  /** Why the choice could not be saved. It can be made again. */
  error?: string | null;
  onCancel: () => void;
}

/** One question with the players as answers, in rows that a thumb can hit. */
export function PlayerPicker(props: PlayerPickerProps) {
  const { title, text, players, words, onPick, none, empty, error, onCancel } = props;
  return (
    <ChoiceSheet title={title} text={text} error={error} onCancel={onCancel}>
      {players.length === 0 && <Banner tone="info" text={empty.text} action={empty.action} />}
      {players.map((player) => (
        <ListRow
          key={player.playerId}
          title={words.playerInPlace({ ...player, position: null })}
          subtitle={player.position === null ? undefined : words.position(player.position)}
          accessibilityLabel={words.playerInPlace(player)}
          onPress={() => onPick(player.playerId)}
        />
      ))}
      {none && <ListRow title={none.label} onPress={none.onPress} />}
    </ChoiceSheet>
  );
}

/** A question whose answers are rows. */
export function ChoiceSheet(props: {
  title: string;
  text?: string;
  error?: string | null;
  onCancel: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const { title, text, error, onCancel, children } = props;
  return (
    <Sheet title={title} onClose={onCancel}>
      {text !== undefined && <Text>{text}</Text>}
      {error && <Banner tone="error" text={error} />}
      {children}
      <Button kind="secondary" label={t('common.cancel')} onPress={onCancel} />
    </Sheet>
  );
}
