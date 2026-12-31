import type { NewOp } from '@ss/scoring';
import type { ActionType } from '@ss/sport-engine';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { ListRow, SheetSteps } from '@/ui';
import { AssistPicker } from './AssistPicker';
import { ChoiceSheet, PlayerPicker } from './PlayerPicker';
import {
  eligible,
  fieldAt,
  momentOf,
  needsPlayer,
  otherSide,
  partners,
  playersOf,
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
  /** Adds what the other team flagged as missing, at the time of play that it named. */
  answers?: string;
}

/** When the other team says that the action happened, and its flag. */
export interface Missing {
  period: number;
  clockMs: number;
  answers: string;
}

/**
 * The questions that follow a tap on an action, until it is saved. Its time is that of the first
 * tap. `question` is what to show, `failure` why an action without questions was not saved.
 */
export function useActionFlow(view: MatchView, words: Words) {
  const { match, pack, def, act } = view;
  const { t } = useI18n();
  const router = useRouter();
  const [flow, setFlow] = useState<Flow | null>(null);
  /** The one that could not be saved, and why. */
  const [failed, setFailed] = useState<{ flow: Flow; text: string } | null>(null);
  const once = useOnce();
  const clearing = useSignOffGuard(view, words);

  const close = () => {
    setFlow(null);
    setFailed(null);
  };

  /** Those of now, or for what was missing those of that time. */
  const playersThen = ({ side, moment, answers }: Flow) =>
    playersOf(pack, match, side, answers === undefined ? undefined : fieldAt(def, match, moment));

  async function save(what: Flow, more: Partial<Extract<NewOp, { kind: 'event' }>> = {}) {
    const { action, side, moment, answers } = what;
    const op: NewOp = {
      kind: 'event',
      type: action.key,
      teamId: pack.fixture[side].id,
      ...moment,
      ...more,
      answers,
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
      partners(action, playersThen(what), more.playerId ?? null).length > 0;
    // Another question may have been opened since.
    setFlow((now) => (now !== what ? now : assist ? { ...what, goal } : null));
  }

  /** `missing`: a flag of the other team, which this action answers. */
  function press(action: ActionType, side: Side, missing?: Missing): void {
    if (once.justDone(`${side} ${action.key}`)) return;
    const moment = missing
      ? { period: missing.period, clockMs: missing.clockMs, at: Date.now() }
      : momentOf(def, match.clock, Date.now());
    const next = { action, side, moment, answers: missing?.answers };
    // A second tap may come before the screen has changed. The time is that of the first.
    if (needsPlayer(action)) setFlow((now) => now ?? next);
    else clearing.guard(() => void save(next));
  }

  function pick(playerId: string): void {
    if (!flow || flow.playerId !== undefined) return;
    if (flow.action.substitution || flow.action.setsPosition) setFlow({ ...flow, playerId });
    else clearing.guard(() => void save(flow, { playerId }));
  }

  function ask(asked: Flow) {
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
    const players = playersThen(asked);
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

  const asks = clearing.question ?? (flow && ask(flow));
  return {
    press,
    question: asks && <SheetSteps>{asks}</SheetSteps>,
    failure: failed && !flow ? failed.text : null,
  };
}
