import type { MatchPart } from '@ss/sdk';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { ConfirmSheet } from '@/ui';
import type { Asked } from './parts';
import type { Side } from './rules';
import { holderOf, otherPhoneOf, partsToTake } from './seating';
import type { MatchView } from './useMatch';

type Failure = Exclude<Asked, 'done'>;

/** Who has a part on another phone. The name may be empty; null when nobody has it there. */
export const holderOfPart = ({ pack, seat }: MatchView, part: MatchPart): string | null =>
  part === 'clock' ? seat.clockHolder : holderOf(pack, seat.deviceId, part);

/** Asks before this phone takes parts of the match from others, and names each of them. */
export function TakeSheet(props: {
  view: MatchView;
  /** What this phone records afterwards. */
  sides: readonly Side[];
  /** This phone has them. */
  onDone: () => void;
  onClose: () => void;
}) {
  const { view, sides, onDone, onClose } = props;
  const { t } = useI18n();
  const { fixture } = view.pack;
  const held = partsToTake(view.pack, view.seat.deviceId, sides).map((part) => ({
    part,
    deviceId: otherPhoneOf(view.pack, view.seat.deviceId, part)?.deviceId,
    name: holderOfPart(view, part) || t('mobile.sync.someone'),
  }));
  /** As they were when the question came up: only from whom it names is anything taken. */
  const [asked, setAsked] = useState(held);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failure | null>(null);
  const names = [...new Set(asked.map(({ name }) => name))].join(', ');
  const nameOf = (part: MatchPart) =>
    part === 'clock' ? t('mobile.take.clock') : fixture[part].name;
  const list = asked.map(({ part, name }) => t('mobile.take.part', { part: nameOf(part), name }));

  async function take(): Promise<void> {
    const isNamed = (now: (typeof held)[number]) =>
      asked.some(
        ({ part, deviceId, name }) =>
          part === now.part && deviceId === now.deviceId && name === now.name,
      );
    if (!held.every(isNamed)) {
      setAsked(held);
      return setFailed('changed');
    }
    setBusy(true);
    setFailed(null);
    const became = await view.choose(
      sides,
      held.map(({ part }) => part),
    );
    setBusy(false);
    if (became === 'done') return onDone();
    setFailed(typeof became === 'object' ? 'refused' : became);
  }
  function reason(why: Failure): string {
    if (why === 'changed') return t('mobile.take.changed');
    if (why === 'unsaved') return t('mobile.storageFailed');
    const still = asked.find(({ part }) => holderOfPart(view, part) !== null);
    if (why === 'offline' || !still) return t('mobile.take.failed');
    const name = holderOfPart(view, still.part) || t('mobile.sync.someone');
    return still.part === 'clock'
      ? t('mobile.take.refusedClock', { name })
      : t('mobile.take.refused', { name, team: nameOf(still.part) });
  }
  return (
    <ConfirmSheet
      visible
      title={t('mobile.take.title', { names })}
      text={[list.join('\n'), t('mobile.take.text')].join('\n\n')}
      error={failed && reason(failed)}
      busy={busy}
      choices={[{ label: t('mobile.take.yes'), busy, onPress: () => void take() }]}
      cancelLabel={t('common.cancel')}
      onCancel={onClose}
    />
  );
}
