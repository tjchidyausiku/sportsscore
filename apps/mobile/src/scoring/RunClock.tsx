import { useState } from 'react';
import { useI18n } from '@/i18n';
import { Button, ConfirmSheet, type ButtonProps } from '@/ui';
import { nextPeriod } from './rules';
import { otherClockPhone } from './seating';
import type { MatchView } from './useMatch';
import { useOnce } from './useOnce';
import type { Words } from './words';

/**
 * In place of the buttons of the clock on a phone that does not run it: takes the clock, or goes
 * on without news of it. `quiet`: there was none for a while.
 */
export function RunClock(props: { view: MatchView; words: Words; quiet: boolean }) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button
        kind="secondary"
        label={t('mobile.clock.here')}
        disabled={props.view.seat.denied}
        onPress={() => setAsking(true)}
      />
      {asking && <Asking {...props} onClose={() => setAsking(false)} />}
    </>
  );
}

function Asking(props: { view: MatchView; words: Words; quiet: boolean; onClose: () => void }) {
  const { view, words, quiet, onClose } = props;
  const { def, match, pack, seat } = view;
  const { clock } = match;
  const { t } = useI18n();
  const once = useOnce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const holder = otherClockPhone(pack, seat.deviceId);
  /** Who runs it, as the question says: nobody else loses it by the answer. */
  const [asked, setAsked] = useState(holder);
  const name = asked && (asked.name || t('mobile.sync.someone'));

  async function run(): Promise<void> {
    setBusy(true);
    setError(null);
    const became = await view.runClock(asked?.deviceId ?? null);
    setBusy(false);
    if (became === 'done') return onClose();
    if (became === 'changed') {
      setAsked(holder);
      return setError(t('mobile.take.changed'));
    }
    setError(t(became === 'unsaved' ? 'mobile.live.unsaved' : 'mobile.take.failed'));
  }
  async function alone(to: 'start' | 'end'): Promise<void> {
    setError(null);
    let went = false;
    await once('alone', async () => {
      went = await view.goAlone(to);
    });
    if (went) onClose();
    else setError(t('mobile.live.unsaved'));
  }

  const choices: ButtonProps[] = [
    { label: t('mobile.clock.hereYes'), busy, onPress: () => void run() },
  ];
  const next = nextPeriod(def, clock.period);
  if (seat.alone && !clock.periodEnded) {
    choices.push({
      kind: 'secondary',
      label: t('mobile.clock.endAlone', { period: words.period(clock.period) }),
      onPress: () => void alone('end'),
    });
  } else if ((quiet || seat.alone) && next !== null) {
    choices.push({
      kind: 'secondary',
      label: t('mobile.clock.startAlone', { period: words.period(next) }),
      onPress: () => void alone('start'),
    });
  }
  return (
    <ConfirmSheet
      visible
      title={t('mobile.clock.hereTitle')}
      text={[
        name === null
          ? t('mobile.clock.hereFree', { team: words.team('home') })
          : t('mobile.clock.hereText', { name }),
        choices.length > 1 && t('mobile.clock.aloneText'),
      ]
        .filter(Boolean)
        .join('\n\n')}
      error={error}
      busy={busy}
      choices={choices}
      cancelLabel={t('common.cancel')}
      onCancel={onClose}
    />
  );
}
