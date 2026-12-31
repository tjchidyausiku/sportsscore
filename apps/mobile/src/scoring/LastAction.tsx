import type { LocalEvent } from '@ss/scoring';
import { useState } from 'react';
import { View, type ViewStyle } from 'react-native';
import { useI18n } from '@/i18n';
import { usePalette } from '@/theme';
import { Button, SheetSteps, Text } from '@/ui';
import { AssistPicker } from './AssistPicker';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * What was logged last, with Undo, and the assist that a goal may still get. Keep it mounted
 * also when there is nothing to undo: a question about a goal that is gone must say so.
 * `lines`: the most that the action itself may take, where the height is limited. What was
 * undone then takes the place of the team. With one line, the buttons are always beside it.
 */
export function LastAction(props: {
  view: MatchView;
  words: Words;
  style?: ViewStyle;
  lines?: 1 | 2;
}) {
  const { view, words, style, lines } = props;
  const { def, last, undone, undo } = view;
  const { t } = useI18n();
  const c = usePalette();
  const once = useOnce();
  /** The goal whose assist is asked for. */
  const [asking, setAsking] = useState<LocalEvent | null>(null);

  const what = last && words.event(last);
  const gone = undone && t('mobile.live.undone', { action: words.event(undone) });
  const action = def.actions.find((a) => a.key === last?.type);
  const takesAssist =
    action?.secondary === 'assist' && last?.playerId != null && last.secondaryPlayerId === null;

  return (
    <>
      {(last || undone) && (
        <View style={[{ gap: 8 }, style]}>
          {gone !== null && !(lines && last) && (
            <Text muted numberOfLines={lines && 1}>
              {gone}
            </Text>
          )}
          {last && (
            <View
              style={{
                flexDirection: 'row',
                flexWrap: lines === 1 ? 'nowrap' : 'wrap',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 140 }}>
                <Text kind="strong" numberOfLines={lines}>
                  {what}
                </Text>
                <Text kind="small" color={c.muted} numberOfLines={lines && 1}>
                  {(lines && gone) || words.team(last.side)}
                </Text>
              </View>
              {takesAssist && (
                <Button
                  kind="secondary"
                  label={t('mobile.live.addAssist')}
                  onPress={() => setAsking(last)}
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
        </View>
      )}
      {asking && (
        <SheetSteps>
          <AssistPicker view={view} words={words} goal={asking} onClose={() => setAsking(null)} />
        </SheetSteps>
      )}
    </>
  );
}
