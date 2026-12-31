import { View } from 'react-native';
import { TeamBadge, Text } from '@/ui';
import { SIDES } from './rules';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** Both teams, with the score when there is one to show. */
export function TeamRows(props: { view: MatchView; words: Words; score: boolean }) {
  const { view, words, score } = props;
  return (
    <View accessible accessibilityLabel={score ? words.score : undefined} style={{ gap: 12 }}>
      {SIDES.map((side) => (
        <View key={side} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <TeamBadge name={words.team(side)} logoUrl={view.pack.fixture[side].logoUrl} size={48} />
          <Text kind="title" style={{ flex: 1 }}>
            {words.team(side)}
          </Text>
          {score && (
            <Text kind="title" style={{ fontVariant: ['tabular-nums'] }}>
              {view.match.score[side]}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}
