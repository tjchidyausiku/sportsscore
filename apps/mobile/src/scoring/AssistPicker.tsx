import type { LocalEvent } from '@ss/scoring';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { EventGone } from './EventGone';
import { PlayerPicker } from './PlayerPicker';
import { fieldAt, findEvent, partners, playersOf } from './rules';
import { useSignOffGuard } from './SignedOff';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** Asks for the assist of a goal that is logged already. Closing it leaves the goal as it is. */
export function AssistPicker(props: {
  view: MatchView;
  words: Words;
  goal: Pick<LocalEvent, 'opId' | 'eventId'>;
  onClose: () => void;
}) {
  const { view, words, onClose } = props;
  const { match, pack, def, correct } = view;
  const { t } = useI18n();
  const once = useOnce();
  const { guard, question } = useSignOffGuard(view, words);
  const [error, setError] = useState<string | null>(null);
  const goal = findEvent(match, props.goal);
  const action = def.actions.find((a) => a.key === goal?.type);
  if (!goal?.mine || !action) {
    return <EventGone taken={view.seat.isTheirs(props.goal)} onClose={onClose} />;
  }

  async function pick(secondaryPlayerId: string): Promise<void> {
    setError(null);
    let found = false;
    const saved = await once(
      'assist',
      async () => {
        found = await correct(props.goal, { secondaryPlayerId });
      },
      (err) => setError(words.failure(err)),
    );
    if (saved === true && found) onClose();
  }
  if (question) return question;
  return (
    <PlayerPicker
      title={t('mobile.live.assistBy')}
      text={words.event(goal)}
      players={partners(
        action,
        playersOf(pack, match, goal.side, fieldAt(def, match, goal, goal)),
        goal.playerId,
      )}
      words={words}
      onPick={(playerId) => guard(() => void pick(playerId))}
      none={{ label: t('mobile.edit.noAssist'), onPress: onClose }}
      empty={{ text: t('mobile.live.emptyField', { team: words.team(goal.side) }) }}
      error={error}
      onCancel={onClose}
    />
  );
}
