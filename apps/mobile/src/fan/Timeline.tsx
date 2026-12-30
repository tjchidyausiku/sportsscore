import type { PublicMatch } from '@ss/sdk';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Button, ListRow, Text } from '@/ui';
import { eventWords } from './words';

/** A netball match has over a hundred actions. */
const FEW = 12;

/** What happened, the latest first. */
export function Timeline({ match }: { match: PublicMatch }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const { timeline, lineups, sport } = match;
  // An action has no id; its place from the start stays while others are added.
  const events = timeline.map((event, i) => ({ event, key: i })).reverse();
  const shown = all ? events : events.slice(0, FEW);
  return (
    <View>
      <Text kind="heading" accessibilityRole="header">
        {t('mobile.timeline.title')}
      </Text>
      {events.length === 0 && <Text muted>{t('mobile.timeline.none')}</Text>}
      {shown.map(({ event, key }) => (
        <ListRow
          key={key}
          title={eventWords(t, sport, event, lineups?.[event.side] ?? [])}
          subtitle={match[event.side].name}
        />
      ))}
      {events.length > shown.length && (
        <Button
          kind="secondary"
          label={t('mobile.timeline.all', { count: events.length })}
          onPress={() => setAll(true)}
        />
      )}
    </View>
  );
}
