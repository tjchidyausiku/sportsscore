import { clockAt, type LocalEvent } from '@ss/scoring';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, ConfirmSheet, ListRow, Sheet, SheetSteps, TextField } from '@/ui';
import { EventGone } from './EventGone';
import { ChoiceSheet, PlayerPicker } from './PlayerPicker';
import {
  clockOfMinute,
  eligible,
  fieldAt,
  findEvent,
  needsPlayer,
  partners,
  playersOf,
  type Correction,
  type Player,
} from './rules';
import { useSignOffGuard } from './SignedOff';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

type Question = 'type' | 'player' | 'second' | 'position' | 'remove';

export interface EventEditorProps {
  view: MatchView;
  words: Words;
  event: LocalEvent;
  onClose: () => void;
}

/** Corrects an action that was logged, at the same time of play unless that is changed. */
export function EventEditor(props: EventEditorProps) {
  return (
    <SheetSteps>
      <EventCorrection {...props} />
    </SheetSteps>
  );
}

/** The same, for a panel that is open already. */
export function EventCorrection(props: EventEditorProps) {
  const event = findEvent(props.view.match, props.event);
  if (event?.mine) return <Correcting {...props} event={event} />;
  return <EventGone taken={props.view.seat.isTheirs(props.event)} onClose={props.onClose} />;
}

function Correcting(props: EventEditorProps) {
  const { view, words, event, onClose } = props;
  const { match, pack, def, correct } = view;
  const { side } = event;
  const { t } = useI18n();
  const once = useOnce();
  const { guard, question } = useSignOffGuard(view, words);
  const [type, setType] = useState(event.type);
  const [playerId, setPlayerId] = useState(event.playerId);
  const [secondId, setSecondId] = useState(event.secondaryPlayerId);
  const [position, setPosition] = useState(event.position);
  const [minute, setMinute] = useState(String(event.minute));
  const [added, setAdded] = useState(event.added > 0 ? String(event.added) : '');
  const [asking, setAsking] = useState<Question | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const action = def.actions.find((a) => a.key === type);
  const { period: lastPeriod } = match.clock;

  /** When it happened; null for a minute that was not played. */
  function when(): { period: number; clockMs: number } | null {
    const added_ = added === '' ? 0 : Number(added);
    if (Number(minute) === event.minute && added_ === event.added) {
      return { period: event.period, clockMs: event.clockMs };
    }
    // A match that was scored on the web has no clock to compare with.
    const at = clockOfMinute(def, Number(minute), added_, lastPeriod || def.periods.count);
    if (!at || at.period < lastPeriod || lastPeriod === 0) return at;
    return at.clockMs <= clockAt(def, match.clock, Date.now()).clockMs ? at : null;
  }
  const at = when();
  const field = fieldAt(def, match, at ?? event, event);
  const players = playersOf(pack, match, side, field);
  const close = () => {
    setAsking(null);
    setProblem(null);
  };

  function chooseType(key: string): void {
    const next = def.actions.find((a) => a.key === key);
    setType(key);
    if (next && !eligible(next, players).some((p) => p.playerId === playerId)) setPlayerId(null);
    if (next?.secondary !== action?.secondary) setSecondId(null);
    if (!next?.setsPosition) setPosition(null);
    close();
  }

  async function store(change: Correction | null): Promise<void> {
    let found = false;
    const saved = await once(
      'edit',
      async () => {
        found = await correct(event, change);
      },
      (err) => setProblem(words.failure(err)),
    );
    // One that is gone is not in the match any more, and `EventCorrection` says so.
    if (saved === true && found) onClose();
  }

  function save(): void {
    if (!action) return setProblem(t('errors.unknown'));
    if (!at) return setProblem(t('mobile.edit.notPlayed'));
    if (needsPlayer(action) && playerId === null) return setProblem(t('mobile.edit.needsPlayer'));
    if (action.substitution && secondId === null) return setProblem(t('mobile.edit.needsSecond'));
    if (secondId !== null && secondId === playerId) return setProblem(t('mobile.edit.samePlayer'));
    if (action.setsPosition && position === null) {
      return setProblem(t('mobile.edit.needsPosition'));
    }
    const same =
      type === event.type &&
      playerId === event.playerId &&
      secondId === event.secondaryPlayerId &&
      position === event.position &&
      at.period === event.period &&
      at.clockMs === event.clockMs;
    if (same) return onClose();
    // As the questions do, for the minute that is entered now.
    const has = (list: readonly Player[], id: string) => list.some((p) => p.playerId === id);
    if (playerId !== null && !has(eligible(action, players), playerId)) {
      return setProblem(t('mobile.edit.notThen', { player: words.player(side, playerId) }));
    }
    if (secondId !== null && !has(partners(action, players, playerId), secondId)) {
      return setProblem(
        t(action.substitution ? 'mobile.edit.notOnThen' : 'mobile.edit.notThen', {
          player: words.player(side, secondId),
        }),
      );
    }
    setProblem(null);
    guard(() => void store({ type, playerId, secondaryPlayerId: secondId, position, ...at }));
  }

  if (question) return question;
  if (asking === 'type') {
    return (
      <ChoiceSheet title={t('mobile.edit.type')} onCancel={close}>
        {def.actions.map(({ key }) => (
          <ListRow key={key} title={words.action(key)} onPress={() => chooseType(key)} />
        ))}
      </ChoiceSheet>
    );
  }
  if (asking === 'position') {
    return (
      <ChoiceSheet title={t('mobile.edit.position')} onCancel={close}>
        {def.positions.map(({ key }) => (
          <ListRow
            key={key}
            title={words.position(key)}
            onPress={() => {
              setPosition(key);
              close();
            }}
          />
        ))}
      </ChoiceSheet>
    );
  }
  if (action && (asking === 'player' || asking === 'second')) {
    const first = asking === 'player';
    const choose = (id: string | null) => {
      (first ? setPlayerId : setSecondId)(id);
      close();
    };
    const optional = first ? !needsPlayer(action) : !action.substitution;
    return (
      <PlayerPicker
        title={words.action(type)}
        text={t(
          first
            ? 'mobile.edit.player'
            : action.substitution
              ? 'mobile.edit.comesOn'
              : 'mobile.edit.assist',
        )}
        players={first ? eligible(action, players) : partners(action, players, playerId)}
        words={words}
        onPick={choose}
        none={
          optional
            ? {
                label: t(first ? 'mobile.edit.unknownPlayer' : 'mobile.edit.noAssist'),
                onPress: () => choose(null),
              }
            : undefined
        }
        empty={{ text: t('mobile.edit.nobody') }}
        onCancel={close}
      />
    );
  }
  if (asking === 'remove') {
    return (
      <ConfirmSheet
        visible
        title={t('mobile.edit.removeTitle')}
        text={words.event(event)}
        error={problem}
        choices={[
          {
            label: t('mobile.edit.removeYes'),
            kind: 'danger',
            onPress: () => guard(() => void store(null)),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={close}
      />
    );
  }

  const row = (label: string, value: string, question: Question) => (
    <ListRow
      title={value}
      subtitle={label}
      accessibilityLabel={t('mobile.edit.row', { label, value })}
      accessibilityHint={t('mobile.edit.change')}
      onPress={() => setAsking(question)}
    />
  );
  const nameOf = (id: string | null, none: string) => (id === null ? none : words.player(side, id));
  const missing = t('mobile.edit.choose');
  return (
    <Sheet title={t('mobile.edit.title')} onClose={onClose}>
      {problem && <Banner tone="error" text={problem} />}
      <View>
        {row(t('mobile.edit.type'), words.action(type), 'type')}
        {row(
          t('mobile.edit.player'),
          nameOf(
            playerId,
            action && !needsPlayer(action) ? t('mobile.edit.unknownPlayer') : missing,
          ),
          'player',
        )}
        {action?.secondary === 'assist' &&
          row(t('mobile.edit.assist'), nameOf(secondId, t('mobile.edit.noAssist')), 'second')}
        {action?.secondary === 'subOn' &&
          row(t('mobile.edit.comesOn'), nameOf(secondId, missing), 'second')}
        {action?.setsPosition &&
          row(
            t('mobile.edit.position'),
            position === null ? missing : words.position(position),
            'position',
          )}
      </View>
      <TextField
        label={t('mobile.edit.minute')}
        value={minute}
        onChangeText={(text) => setMinute(text.trim())}
        keyboardType="number-pad"
      />
      <TextField
        label={t('mobile.edit.added')}
        value={added}
        onChangeText={(text) => setAdded(text.trim())}
        keyboardType="number-pad"
      />
      <Button label={t('common.save')} onPress={save} />
      <Button
        kind="danger"
        label={t('mobile.edit.remove')}
        onPress={() => {
          setProblem(null);
          setAsking('remove');
        }}
      />
      <Button kind="secondary" label={t('common.cancel')} onPress={onClose} />
    </Sheet>
  );
}
