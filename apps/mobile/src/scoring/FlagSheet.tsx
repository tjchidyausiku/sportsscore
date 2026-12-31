import type { LocalEvent, NewOp } from '@ss/scoring';
import { isNote } from '@ss/scoring';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { Banner, Button, Sheet, Text, TextField } from '@/ui';
import { flagsOn, tellFlag } from './flags';
import { findEvent, refOf, type Side } from './rules';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** Saves something about a flag once, and says why when that failed. */
export function useFlagging(view: MatchView, words: Words, onDone: () => void) {
  const once = useOnce();
  const [problem, setProblem] = useState<string | null>(null);
  return {
    problem,
    setProblem,
    save: async (op: NewOp): Promise<void> => {
      setProblem(null);
      const saved = await once(
        op.kind,
        () => view.act(op),
        (err) => setProblem(words.failure(err)),
      );
      if (saved === true) onDone();
    },
  };
}

/** What a team can add to a flag. The other team reads it, and an admin. */
export function NoteField(props: {
  team: string;
  value: string;
  onChange: (note: string) => void;
}) {
  const { t } = useI18n();
  return (
    <TextField
      label={t('mobile.flag.note', { team: props.team })}
      value={props.value}
      onChangeText={props.onChange}
    />
  );
}

/** That a flag removes the signatures, while it would. One alone stays: see `reopen` of the API. */
export function ClearsSignatures({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const { record, signOffs } = view.match;
  if (record.verification !== 'confirmed' && record.verification !== 'league') return null;
  const who = signOffs.map(({ role }) => words.role(role)).join(', ');
  return <Banner tone="warning" text={t('mobile.flag.clears', { who })} />;
}

/**
 * Says that an entry of the other team is wrong, or takes that back. The entry itself stays as it
 * is: only its own team corrects it.
 */
export function FlagSheet(props: {
  view: MatchView;
  words: Words;
  event: LocalEvent;
  /** The side that disagrees. */
  side: Side;
  onClose: () => void;
}) {
  const { view, words, side, onClose } = props;
  const { t } = useI18n();
  const [note, setNote] = useState('');
  const { problem, setProblem, save } = useFlagging(view, words, onClose);
  const event = findEvent(view.match, props.event);
  const { open, stands } = event ? flagsOn(view.match, event) : { open: null, stands: false };
  if (!event || (stands && !open)) {
    return (
      <Sheet title={t('mobile.flag.goneTitle')} onClose={onClose}>
        <Text>{t(event ? 'mobile.flag.stands' : 'mobile.flag.gone')}</Text>
        <Button label={t('mobile.close')} onPress={onClose} />
      </Sheet>
    );
  }
  const team = words.team(event.side);
  const what = t('mobile.live.actionFor', { team, action: words.event(event) });
  const error = problem && <Banner tone="error" text={problem} />;
  const cancel = <Button kind="secondary" label={t('common.cancel')} onPress={onClose} />;
  if (open) {
    return (
      <Sheet title={t('mobile.flag.takeBackTitle')} onClose={onClose}>
        <Text>{what}</Text>
        {open.note !== null && <Text muted>{tellFlag(t, words, open, side)}</Text>}
        {error}
        <Button
          label={t('mobile.flag.takeBack')}
          onPress={() => void save({ kind: 'withdrawFlag', flagOpId: open.opId })}
        />
        {cancel}
      </Sheet>
    );
  }
  function flag(about: LocalEvent): void {
    if (!isNote(note)) return setProblem(t('mobile.flag.noteInvalid'));
    void save({ kind: 'flag', side, about: refOf(about), note: note.trim() || undefined });
  }
  return (
    <Sheet title={t('mobile.flag.title')} onClose={onClose}>
      <Text>{what}</Text>
      <Text muted>{t('mobile.flag.text', { team })}</Text>
      <ClearsSignatures view={view} words={words} />
      {error}
      <NoteField team={team} value={note} onChange={setNote} />
      <Button label={t('mobile.flag.wrong')} onPress={() => flag(event)} />
      {cancel}
    </Sheet>
  );
}
