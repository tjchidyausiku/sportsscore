import type { LocalEvent } from '@ss/scoring';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Button, ListRow, Text } from '@/ui';
import { EventEditor } from './EventEditor';
import { isOurs } from './openMatch';
import { takesActions } from './rules';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** A netball match has over a hundred actions; drawing all of them would slow every tap. */
const FEW = 12;
/** So long after another phone moved the rows, a tap was meant for the one that was there. */
const MOVED_MS = 600;

/** The match so far, the latest first. A tap on an action that is recorded here corrects it. */
export function TimelineList({ view, words }: { view: MatchView; words: Words }) {
  const { match, mine, closure } = view;
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<LocalEvent | null>(null);
  const events = [...match.timeline].reverse();
  const theirs = events.flatMap((e) => (e.mine ? [] : [e.opId ?? e.eventId])).join(' ');
  const before = useRef({ theirs, movedAt: 0 });
  useEffect(() => {
    if (before.current.theirs !== theirs) before.current = { theirs, movedAt: Date.now() };
  }, [theirs]);
  const open = (event: LocalEvent) => {
    if (Math.abs(Date.now() - before.current.movedAt) >= MOVED_MS) setEditing(event);
  };
  const shown = all ? events : events.slice(0, FEW);
  return (
    <View>
      <Text kind="heading" accessibilityRole="header">
        {t('mobile.timeline.title')}
      </Text>
      {events.length === 0 && <Text muted>{t('mobile.timeline.none')}</Text>}
      {shown.map((event) => {
        const what = words.event(event);
        const ours = isOurs(event, mine);
        const edit = takesActions(closure) && ours && event.mine ? () => open(event) : undefined;
        return (
          <ListRow
            key={event.opId ?? event.eventId ?? event.seq}
            title={what}
            subtitle={[
              words.team(event.side),
              !event.sent && t(ours ? 'mobile.timeline.unsent' : 'mobile.timeline.others'),
            ]
              .filter(Boolean)
              .join(' · ')}
            accessibilityLabel={t('mobile.timeline.edit', {
              action: what,
              team: words.team(event.side),
            })}
            onPress={edit}
          />
        );
      })}
      {events.length > shown.length && (
        <Button
          kind="secondary"
          label={t('mobile.timeline.all', { count: events.length })}
          onPress={() => setAll(true)}
        />
      )}
      {editing && (
        <EventEditor
          key={editing.seq}
          view={view}
          words={words}
          event={editing}
          onClose={() => setEditing(null)}
        />
      )}
    </View>
  );
}
