import type { PublicLineupEntry, PublicMatch } from '@ss/sdk';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { ListRow, Text } from '@/ui';
import { playerWords, positionWords } from './words';

/** Who plays, and who is on the bench. */
export function Lineups({ match }: { match: PublicMatch }) {
  const { t } = useI18n();
  const { lineups, sport } = match;
  if (!lineups) return null;
  const list = (title: string, entries: PublicLineupEntry[]) =>
    entries.length > 0 && (
      <View key={title}>
        <Text kind="heading" accessibilityRole="header">
          {title}
        </Text>
        {entries.map((entry, i) => (
          <ListRow
            key={entry.player?.id ?? i}
            title={playerWords(t, entry.player, entry.shirtNumber)}
            subtitle={positionWords(t, sport, entry.position) ?? undefined}
          />
        ))}
      </View>
    );
  return (
    <>
      {(['home', 'away'] as const).map((side) => {
        const team = match[side].name;
        const entries = lineups[side];
        if (entries.length === 0) {
          return (
            <View key={side} style={{ gap: 4 }}>
              <Text kind="heading" accessibilityRole="header">
                {t('mobile.fixture.lineupOf', { team })}
              </Text>
              <Text muted>{t('mobile.fixture.noLineup')}</Text>
            </View>
          );
        }
        return (
          <View key={side} style={{ gap: 16 }}>
            {list(
              t('mobile.fixture.starting', { team }),
              entries.filter(({ starter }) => starter),
            )}
            {list(
              t('mobile.fixture.bench', { team }),
              entries.filter(({ starter }) => !starter),
            )}
          </View>
        );
      })}
    </>
  );
}
