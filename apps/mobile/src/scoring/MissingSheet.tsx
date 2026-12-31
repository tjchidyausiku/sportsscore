import { isNote } from '@ss/scoring';
import { matchMinute } from '@ss/sport-engine';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { Banner, Button, ListRow, Sheet, SheetSteps, Text, TextField } from '@/ui';
import { ClearsSignatures, NoteField, useFlagging } from './FlagSheet';
import { ChoiceSheet } from './PlayerPicker';
import { clockOfPlayed, momentOf, otherSide, type Side } from './rules';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * Tells the other team that something is missing in its entries: which action, and when. The time
 * is that of the tap that opened this, until another minute is typed.
 */
export function MissingSheet(props: {
  view: MatchView;
  words: Words;
  /** The side that misses it. */
  side: Side;
  onClose: () => void;
}) {
  const { view, words, side, onClose } = props;
  const { match, def } = view;
  const { t } = useI18n();
  const [opened] = useState(() => {
    // A match that was scored on the web has no clock.
    if (match.clock.period === 0) return null;
    const { period, clockMs } = momentOf(def, match.clock, Date.now());
    const shown = matchMinute(def, { period, clockMs });
    const added = shown.added > 0 ? String(shown.added) : '';
    return { at: { period, clockMs }, minute: String(shown.minute), added };
  });
  const [type, setType] = useState<string | null>(null);
  const [minute, setMinute] = useState(opened?.minute ?? '');
  const [added, setAdded] = useState(opened?.added ?? '');
  const [note, setNote] = useState('');
  const { problem, setProblem, save } = useFlagging(view, words, onClose);
  const team = words.team(otherSide(side));

  function send(what: string): void {
    const isOpened = opened !== null && minute === opened.minute && added === opened.added;
    const at = isOpened ? opened.at : clockOfPlayed(def, match.clock, minute, added);
    if (!at) return setProblem(t('mobile.edit.notPlayed'));
    if (!isNote(note)) return setProblem(t('mobile.flag.noteInvalid'));
    void save({
      kind: 'flag',
      side,
      missing: { type: what, ...at },
      note: note.trim() || undefined,
    });
  }

  if (type === null) {
    return (
      <SheetSteps>
        <ChoiceSheet title={t('mobile.flag.missingAction', { team })} onCancel={onClose}>
          {def.actions.map(({ key }) => (
            <ListRow key={key} title={words.action(key)} onPress={() => setType(key)} />
          ))}
        </ChoiceSheet>
      </SheetSteps>
    );
  }
  return (
    <SheetSteps>
      <Sheet title={t('mobile.flag.missingWhen')} onClose={onClose}>
        <Text>{t('mobile.live.actionFor', { team, action: words.action(type) })}</Text>
        <ClearsSignatures view={view} words={words} />
        {problem && <Banner tone="error" text={problem} />}
        <TextField
          label={t('mobile.edit.minute')}
          value={minute}
          onChangeText={(text) => setMinute(text.trim())}
          keyboardType="number-pad"
        />
        <TextField
          label={t('mobile.edit.added')}
          value={added}
          onChangeText={(text) => setAdded(text.trim())}
          keyboardType="number-pad"
        />
        <NoteField team={team} value={note} onChange={setNote} />
        <Button label={t('mobile.flag.missingSend', { team })} onPress={() => send(type)} />
        <Button kind="secondary" label={t('common.cancel')} onPress={onClose} />
      </Sheet>
    </SheetSteps>
  );
}
