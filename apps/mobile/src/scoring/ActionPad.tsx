import type { ActionType } from '@ss/sport-engine';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, Text } from '@/ui';
import { takesActions, type Side } from './rules';
import { useActionFlow } from './useActionFlow';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** The place of a team's buttons: below those of the other team, or half of the width. */
const STACKED = { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' } as const;
const BESIDE = { flexGrow: 1, flexShrink: 1, flexBasis: 0 } as const;

/**
 * A button for every action of the sport and each team that is recorded here. One team has the whole width, two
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
  const { match, def } = view;
  const { t } = useI18n();
  const { press, question, failure } = useActionFlow(view, words);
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
      {failure !== null && !view.unsaved && <Banner tone="error" text={failure} />}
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
      {question}
    </View>
  );
}
