import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Button, Text } from '@/ui';
import { flagsOn, openFlags } from './flags';
import { MissingEntries } from './MissingEntries';
import { useEntries } from './useEntries';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** A netball match has over a hundred actions; drawing all of them would slow every tap. */
const FEW = 12;

/** The match so far, the latest first. See `useEntries` for what a tap does. */
export function TimelineList({ view, words }: { view: MatchView; words: Words }) {
  const { match } = view;
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const { row, question, isMoving } = useEntries(view, words);
  const events = [...match.timeline].reverse();
  const flags = openFlags(match);
  // One that is still to be settled is never hidden.
  const shown = events.filter((e, i) => all || i < FEW || flagsOn(match, e).open);
  return (
    <View>
      <Text kind="heading" accessibilityRole="header">
        {t('mobile.timeline.title')}
      </Text>
      {flags.length > 0 && (
        <Text kind="strong">
          {t(flags.length === 1 ? 'mobile.flag.open.one' : 'mobile.flag.open.many', {
            count: flags.length,
          })}
        </Text>
      )}
      {events.length === 0 && <Text muted>{t('mobile.timeline.none')}</Text>}
      {shown.map((event) => row(event))}
      {events.length > shown.length && (
        <Button
          kind="secondary"
          label={t('mobile.timeline.all', { count: events.length })}
          onPress={() => setAll(true)}
        />
      )}
      <MissingEntries view={view} words={words} isMoving={isMoving} />
      {question}
    </View>
  );
}
