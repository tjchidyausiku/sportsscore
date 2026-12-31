import type { LocalEvent } from '@ss/scoring';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n';
import { ListRow, Text } from '@/ui';
import { EventEditor } from './EventEditor';
import { FlagLine } from './FlagLine';
import { flagsNow, flagsOn, tellFlag } from './flags';
import { FlagSheet } from './FlagSheet';
import { isOurs } from './openMatch';
import { takesActions } from './rules';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** So long after another phone moved the rows, a tap was meant for the one that was there. */
const MOVED_MS = 600;

/**
 * The actions of the match as rows. A tap on one that is recorded here corrects it; one on an
 * action of the other team says that it is wrong. `question` is what to show after a tap.
 * `isMoving`: whether the rows moved so recently that a tap was meant for another one.
 */
export function useEntries(view: MatchView, words: Words) {
  const { match, mine, closure } = view;
  const { t } = useI18n();
  const [editing, setEditing] = useState<LocalEvent | null>(null);
  const own = flagsNow(view);
  // What somebody else says about an entry makes its row higher.
  const theirs = [
    ...match.timeline.flatMap((e) => (e.mine ? [] : [e.opId ?? e.eventId])),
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
  const close = () => setEditing(null);

  /** `remark`: what else to say about it. */
  function row(event: LocalEvent, remark?: string): ReactNode {
    const what = words.event(event);
    const ours = isOurs(event, mine);
    const { open: flag, stands } = flagsOn(match, event);
    const mayEdit = takesActions(closure) && ours && event.mine;
    const mayFlag = own !== null && event.side !== own && event.sent && (flag || !stands);
    const said = flag ? tellFlag(t, words, flag, own) : stands ? t('mobile.flag.stands') : null;
    const tap = !mayFlag
      ? 'mobile.timeline.edit'
      : flag
        ? 'mobile.timeline.takeBack'
        : 'mobile.timeline.disagree';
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
          stands && !flag && t('mobile.flag.stands'),
          remark,
        ]
          .filter(Boolean)
          .join('\n')}
        note={flag && <FlagLine text={tellFlag(t, words, flag, own)} />}
        trailing={
          mayFlag && (
            <Text kind="small" style={{ maxWidth: '40%', textAlign: 'right' }}>
              {t(flag ? 'mobile.flag.takeBack' : 'mobile.flag.disagree')}
            </Text>
          )
        }
        accessibilityLabel={[t(tap, named), said, remark].filter(Boolean).join('. ')}
        onPress={mayEdit || mayFlag ? () => open(event) : undefined}
      />
    );
  }

  const question = editing && (
    <>
      {own !== null && editing.side !== own ? (
        <FlagSheet view={view} words={words} event={editing} side={own} onClose={close} />
      ) : (
        <EventEditor key={editing.seq} view={view} words={words} event={editing} onClose={close} />
      )}
    </>
  );
  return { row, question, isMoving };
}
