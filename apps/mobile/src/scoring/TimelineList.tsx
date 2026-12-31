import type { LocalEvent } from '@ss/scoring';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Button, ListRow, Text } from '@/ui';
import { EventEditor } from './EventEditor';
import { flagsNow, flagsOn, openFlags, tellFlag } from './flags';
import { FlagSheet } from './FlagSheet';
import { MissingEntries } from './MissingEntries';
import { isOurs } from './openMatch';
import { takesActions } from './rules';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** A netball match has over a hundred actions; drawing all of them would slow every tap. */
const FEW = 12;
/** So long after another phone moved the rows, a tap was meant for the one that was there. */
const MOVED_MS = 600;

/**
 * The match so far, the latest first. A tap on an action that is recorded here corrects it; one on
 * an action of the other team says that it is wrong.
 */
export function TimelineList({ view, words }: { view: MatchView; words: Words }) {
  const { match, mine, closure } = view;
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<LocalEvent | null>(null);
  const events = [...match.timeline].reverse();
  const own = flagsNow(view);
  const flags = openFlags(match);
  // What somebody else says about an entry makes its row higher.
  const theirs = [
    ...events.flatMap((e) => (e.mine ? [] : [e.opId ?? e.eventId])),
    ...match.flags.flatMap((f) => (f.bySide === own ? [] : [f.opId, f.outcome])),
    ...match.flags.flatMap((f) => (f.outcome === 'dismissed' ? [f.opId] : [])),
  ].join(' ');
  const before = useRef({ theirs, movedAt: 0 });
  useEffect(() => {
    if (before.current.theirs !== theirs) before.current = { theirs, movedAt: Date.now() };
  }, [theirs]);
  const isMoving = () => Math.abs(Date.now() - before.current.movedAt) < MOVED_MS;
  const open = (event: LocalEvent) => {
    if (!isMoving()) setEditing(event);
  };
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
      {shown.map((event) => {
        const what = words.event(event);
        const ours = isOurs(event, mine);
        const { open: flag, stands } = flagsOn(match, event);
        const mayEdit = takesActions(closure) && ours && event.mine;
        const mayFlag = own !== null && event.side !== own && event.sent && (flag || !stands);
        const said = flag ? tellFlag(t, words, flag, own) : stands ? t('mobile.flag.stands') : null;
        const named = { action: what, team: words.team(event.side) };
        return (
          <ListRow
            key={event.opId ?? event.eventId ?? event.seq}
            title={what}
            subtitle={[
              [
                words.team(event.side),
                !event.sent && t(ours ? 'mobile.timeline.unsent' : 'mobile.timeline.others'),
              ]
                .filter(Boolean)
                .join(' · '),
              said,
            ]
              .filter(Boolean)
              .join('\n')}
            trailing={mayFlag && <Text kind="small">{t('mobile.flag.disagree')}</Text>}
            accessibilityLabel={[
              t(mayFlag ? 'mobile.timeline.disagree' : 'mobile.timeline.edit', named),
              said,
            ]
              .filter(Boolean)
              .join('. ')}
            onPress={mayEdit || mayFlag ? () => open(event) : undefined}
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
      <MissingEntries view={view} words={words} isMoving={isMoving} />
      {editing && own !== null && editing.side !== own && (
        <FlagSheet
          view={view}
          words={words}
          event={editing}
          side={own}
          onClose={() => setEditing(null)}
        />
      )}
      {editing && (own === null || editing.side === own) && (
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
