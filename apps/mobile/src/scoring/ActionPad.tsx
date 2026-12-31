import type { NewOp } from '@ss/scoring';
import type { ActionType } from '@ss/sport-engine';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, ListRow, SheetSteps, Text } from '@/ui';
import { AssistPicker } from './AssistPicker';
import { ChoiceSheet, PlayerPicker } from './PlayerPicker';
import {
  eligible,
  momentOf,
  needsPlayer,
  otherSide,
  partners,
  playersOf,
  takesActions,
  type Moment,
  type Side,
} from './rules';
import { useSignOffGuard } from './SignedOff';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** An action from its first tap until it is saved. */
interface Flow {
  action: ActionType;
  side: Side;
  moment: Moment;
  playerId?: string;
  /** `opId` of the goal once it is saved: only its assist is still asked for. */
  goal?: string;
}

/** The place of a team's buttons: below those of the other team, or half of the width. */
const STACKED = { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' } as const;
const BESIDE = { flexGrow: 1, flexShrink: 1, flexBasis: 0 } as const;

/**
 * A button for every action of the sport and each team that is recorded here, and the questions
 * that follow. The time of an action is that of its first tap. One team has the whole width, two
 * buttons to a row. A team that another phone takes meanwhile keeps its place: its buttons only
 * stop working.
 */
export function ActionPad(props: {
  view: MatchView;
  words: Words;
  stacked: boolean;
  sides: readonly Side[];
}) {
  const { view, words, stacked, sides } = props;
  const { match, pack, def, act } = view;
  const { t } = useI18n();
  const router = useRouter();
  const [flow, setFlow] = useState<Flow | null>(null);
  /** The one that could not be saved, and why. */
  const [failed, setFailed] = useState<{ flow: Flow; text: string } | null>(null);
  const once = useOnce();
  const clearing = useSignOffGuard(view, words);
  const started = match.clock.period > 0;
  /**
   * Why nothing can be logged yet. Another phone may start the match, so the place of the words
   * stays when they have gone.
   */
  const [waiting] = useState(() =>
    started ? null : t(view.seat.clock ? 'mobile.live.startFirst' : 'mobile.live.waitForStart'),
  );
  const perRow = sides.length === 1 && !stacked ? 2 : 1;
  const rows: ActionType[][] = [];
  for (let i = 0; i < def.actions.length; i += perRow) rows.push(def.actions.slice(i, i + perRow));

  const close = () => {
    setFlow(null);
    setFailed(null);
  };

  async function save(what: Flow, more: Partial<Extract<NewOp, { kind: 'event' }>> = {}) {
    const { action, side, moment } = what;
    const op: NewOp = {
      kind: 'event',
      type: action.key,
      teamId: pack.fixture[side].id,
      ...moment,
      ...more,
    };
    setFailed(null);
    let goal: string | undefined;
    const saved = await once(
      `${side} ${action.key}`,
      async () => {
        goal = (await act(op))[0]?.opId;
      },
      // The question stays, so that the answer can be given again with the same time.
      (err) => setFailed({ flow: what, text: words.failure(err) }),
    );
    if (saved !== true) return;
    const assist =
      action.secondary === 'assist' &&
      partners(action, playersOf(pack, match, side), more.playerId ?? null).length > 0;
    // Another question may have been opened since.
    setFlow((now) => (now !== what ? now : assist ? { ...what, goal } : null));
  }

  function press(action: ActionType, side: Side): void {
    if (once.justDone(`${side} ${action.key}`)) return;
    const next = { action, side, moment: momentOf(def, match.clock, Date.now()) };
    // A second tap may come before the screen has changed. The time is that of the first.
    if (needsPlayer(action)) setFlow((now) => now ?? next);
    else clearing.guard(() => void save(next));
  }

  function pick(playerId: string): void {
    if (!flow || flow.playerId !== undefined) return;
    if (flow.action.substitution || flow.action.setsPosition) setFlow({ ...flow, playerId });
    else clearing.guard(() => void save(flow, { playerId }));
  }

  function question(asked: Flow) {
    const { action, side, playerId, goal } = asked;
    if (goal !== undefined) {
      return (
        <AssistPicker
          view={view}
          words={words}
          goal={{ opId: goal, eventId: null }}
          onClose={close}
        />
      );
    }
    const team = words.team(side);
    const players = playersOf(pack, match, side);
    const error = failed?.flow === asked ? failed.text : null;
    const lineups = {
      label: t('mobile.match.lineups'),
      onPress: () => {
        close();
        router.navigate(`/scoring/${pack.orgId}/${pack.fixture.id}/lineups`);
      },
    };
    if (playerId !== undefined && action.setsPosition) {
      const now = players.find((p) => p.playerId === playerId)?.position;
      return (
        <ChoiceSheet
          title={t('mobile.live.whichPosition', { player: words.player(side, playerId) })}
          error={error}
          onCancel={close}
        >
          {def.positions
            .filter(({ key }) => key !== now)
            .map(({ key }) => {
              const holder = players.find((p) => p.on && p.position === key);
              return (
                <ListRow
                  key={key}
                  title={words.position(key)}
                  subtitle={
                    holder &&
                    t('mobile.live.positionNow', { player: words.player(side, holder.playerId) })
                  }
                  onPress={() =>
                    clearing.guard(() => void save(asked, { playerId, position: key }))
                  }
                />
              );
            })}
        </ChoiceSheet>
      );
    }
    if (playerId !== undefined) {
      return (
        <PlayerPicker
          title={t('mobile.live.whoComesOn', { player: words.player(side, playerId) })}
          players={partners(action, players, playerId)}
          words={words}
          onPick={(secondaryPlayerId) =>
            clearing.guard(() => void save(asked, { playerId, secondaryPlayerId }))
          }
          empty={{ text: t('mobile.live.emptyBench', { team }), action: lineups }}
          error={error}
          onCancel={close}
        />
      );
    }
    const positions = action.allowedPositions?.map(words.position).join(', ');
    return (
      <PlayerPicker
        title={
          action.substitution
            ? t('mobile.live.whoGoesOff')
            : t('mobile.live.actionFor', { team, action: words.action(action.key) })
        }
        text={
          action.effects.opponentScore
            ? t('mobile.live.countsFor', { team: words.team(otherSide(side)) })
            : undefined
        }
        players={eligible(action, players)}
        words={words}
        onPick={pick}
        empty={{
          text:
            positions === undefined || !players.some((p) => p.on)
              ? t('mobile.live.emptyField', { team })
              : t('mobile.live.emptyPositions', { team, positions }),
          action: lineups,
        }}
        error={error}
        onCancel={close}
      />
    );
  }

  const button = (action: ActionType, side: Side) => (
    <Button
      compact
      kind={action.effects.score || action.effects.opponentScore ? 'primary' : 'secondary'}
      label={words.action(action.key)}
      accessibilityLabel={t('mobile.live.actionFor', {
        team: words.team(side),
        action: words.action(action.key),
      })}
      disabled={!started || !takesActions(view.closure) || !view.seat.records(side)}
      onPress={() => press(action, side)}
    />
  );
  return (
    <View style={{ gap: 12 }}>
      {waiting !== null && (
        <Text
          muted
          accessibilityElementsHidden={started}
          importantForAccessibility={started ? 'no-hide-descendants' : 'auto'}
          style={{ opacity: started ? 0 : 1 }}
        >
          {waiting}
        </Text>
      )}
      {/* The page itself says when the phone could not save. */}
      {failed && !flow && !view.unsaved && <Banner tone="error" text={failed.text} />}
      {/* A key for each layout, so that the views are made anew. React Native keeps what Yoga
          worked out for a view whose style changes: a column that becomes a part of a row would
          be as wide as it was high, and stay so. */}
      <View
        key={stacked ? 'stacked' : 'beside'}
        testID="teams"
        style={{ flexDirection: stacked ? 'column' : 'row', gap: 12 }}
      >
        {sides.map((side) => (
          <View key={side} style={[{ gap: 8 }, stacked ? STACKED : BESIDE]}>
            {/* On one line when beside the other: both columns of buttons start at one height. */}
            <Text
              kind="heading"
              accessibilityRole="header"
              accessibilityLabel={words.team(side)}
              numberOfLines={stacked ? undefined : 1}
            >
              {words.team(side)}
            </Text>
            {rows.map((actions) => (
              <View
                key={actions[0]?.key}
                testID="actions"
                style={{ flexDirection: 'row', alignItems: 'stretch', gap: 8 }}
              >
                {actions.map((action) => (
                  <View key={action.key} style={BESIDE}>
                    {button(action, side)}
                  </View>
                ))}
                {/* So that the last one is not wider than the others. */}
                {actions.length < perRow && <View style={BESIDE} />}
              </View>
            ))}
          </View>
        ))}
      </View>
      {(clearing.question || flow) && (
        <SheetSteps>{clearing.question ?? (flow && question(flow))}</SheetSteps>
      )}
    </View>
  );
}
