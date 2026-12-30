import type { PublicLeaders } from '@ss/sdk';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Empty, ListRow, Text } from '@/ui';
import { word } from './words';

/** The best players of a division, one list for each thing that is counted. */
export function Leaders({ slug, leaders }: { slug: string; leaders: PublicLeaders }) {
  const { t } = useI18n();
  const router = useRouter();
  const boards = leaders.boards.filter(({ rows }) => rows.length > 0);
  if (boards.length === 0) {
    return <Empty title={t('mobile.org.noLeaders')} text={t('mobile.org.noLeadersText')} />;
  }
  return (
    <View style={{ gap: 20 }}>
      {boards.map(({ stat, labelKey, rows }) => (
        <View key={stat}>
          <Text kind="heading" accessibilityRole="header">
            {word(t, labelKey, stat)}
          </Text>
          {rows.map(({ rank, player, team, value }) => (
            <ListRow
              key={`${player.id} ${team.id}`}
              title={player.name}
              subtitle={team.name}
              accessibilityLabel={t('mobile.leaders.row', {
                rank,
                player: player.name,
                team: team.name,
                value,
              })}
              leading={<Text style={{ fontVariant: ['tabular-nums'] }}>{rank}</Text>}
              trailing={
                <Text kind="strong" style={{ fontVariant: ['tabular-nums'] }}>
                  {value}
                </Text>
              }
              onPress={() => router.push(`/team/${slug}/${team.id}`)}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
