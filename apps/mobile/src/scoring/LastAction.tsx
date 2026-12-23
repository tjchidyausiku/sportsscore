import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { usePalette } from '@/theme';
import { Button, Text } from '@/ui';
import { PlayerPicker } from './PlayerPicker';
import { fieldAt, playersOf, voidOf } from './rules';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** What was logged last, with Undo, and the assist that a goal may still get. */
export function LastAction({ view, words }: { view: MatchView; words: Words }) {
  const { match, pack, def, last, undone, act, undo } = view;
  const { t } = useI18n();
  const c = usePalette();
  const once = useOnce();
  /** `seq` of the goal that is asked about. */
  const [asking, setAsking] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  if (!last && !undone) return null;

  const what = last && words.event(last);
  const action = def.actions.find((a) => a.key === last?.type);
  const takesAssist =
    action?.secondary === 'assist' && last?.playerId != null && last.secondaryPlayerId === null;

  async function assist(secondaryPlayerId: string): Promise<void> {
    if (!last) return;
    const { type, side, playerId, period, clockMs } = last;
    setFailed(false);
    const saved = await once('assist', () =>
      act(voidOf(last), {
        kind: 'event',
        type,
        teamId: pack.fixture[side].id,
        playerId: playerId ?? undefined,
        secondaryPlayerId,
        period,
        clockMs,
      }),
    );
    if (saved === true) setAsking(null);
    if (saved === false) setFailed(true);
  }

  return (
    <View style={{ gap: 8 }}>
      {undone && <Text muted>{t('mobile.live.undone', { action: words.event(undone) })}</Text>}
      {last && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 140 }}>
            <Text kind="strong">{what}</Text>
            <Text kind="small" color={c.muted}>
              {words.team(last.side)}
            </Text>
          </View>
          {takesAssist && (
            <Button
              kind="secondary"
              label={t('mobile.live.addAssist')}
              onPress={() => setAsking(last.seq)}
            />
          )}
          <Button
            kind="secondary"
            label={t('mobile.live.undo')}
            accessibilityLabel={t('mobile.live.undoThis', { action: what ?? '' })}
            onPress={() => void once('undo', undo)}
          />
        </View>
      )}
      {last && asking === last.seq && (
        <PlayerPicker
          title={t('mobile.live.whoAssisted')}
          text={what ?? undefined}
          players={playersOf(pack, match, last.side, fieldAt(def, match, last, last)).filter(
            (p) => p.on && p.playerId !== last.playerId,
          )}
          words={words}
          onPick={(playerId) => void assist(playerId)}
          empty={{ text: t('mobile.live.emptyField', { team: words.team(last.side) }) }}
          error={failed ? t('mobile.live.unsaved') : null}
          onCancel={() => {
            setAsking(null);
            setFailed(false);
          }}
        />
      )}
    </View>
  );
}
