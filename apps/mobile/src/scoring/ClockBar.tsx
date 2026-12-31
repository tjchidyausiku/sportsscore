import { clockAt, type ClockState, type NewOp } from '@ss/scoring';
import { periodWindow, type SportDefinition } from '@ss/sport-engine';
import { useEffect, useState } from 'react';
import { AppState, useWindowDimensions, View, type TextStyle } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, ConfirmSheet, fitNumber, Sheet, SheetSteps, Text, TextField } from '@/ui';
import { FinishMatch } from './FinishMatch';
import { nextPeriod } from './rules';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

const TICK_MS = 250;

/**
 * The running clock. Each tick reads the phone's time, so one that comes late or not at all
 * changes nothing. Only this text is drawn again. `now` gives the time that the clock counts
 * in; pass a stable function.
 */
export function ClockFace(props: {
  def: SportDefinition;
  clock: ClockState;
  now?: () => number;
  /** For a small one, in a list. */
  style?: TextStyle;
  /** The width there is: with large text the clock grows no wider. */
  room?: number;
}) {
  const { def, clock, now = Date.now, style, room } = props;
  const { fontScale } = useWindowDimensions();
  const read = () => clockAt(def, clock, now()).label;
  const [, setLabel] = useState(read);
  useEffect(() => {
    if (!clock.running) return;
    const tick = () => setLabel(clockAt(def, clock, now()).label);
    let timer: ReturnType<typeof setInterval> | undefined;
    const go = () => {
      clearInterval(timer);
      tick();
      timer = setInterval(tick, TICK_MS);
    };
    if (AppState.currentState !== 'background') go();
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'background') clearInterval(timer);
      else if (status === 'active') go();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [def, clock, now]);
  const label = read();
  const fit = room === undefined ? undefined : fitNumber(label, 34, fontScale, room);
  return (
    <Text
      testID="clock"
      numberOfLines={1}
      {...fit}
      style={[
        { fontSize: 34, lineHeight: 40, fontWeight: '700', fontVariant: ['tabular-nums'] },
        fit?.style,
        style,
      ]}
    >
      {label}
    </Text>
  );
}

type ClockOp = Omit<Extract<NewOp, { kind: 'clock' }>, 'kind'>;

/** Everything that starts, stops and corrects the clock. */
export function ClockControls({ view, words }: { view: MatchView; words: Words }) {
  const { match, def, act } = view;
  const { clock } = match;
  const { t } = useI18n();
  const once = useOnce();
  /** The end of a period, as it was when the button was tapped: at the whistle. */
  const [ending, setEnding] = useState<ClockOp | null>(null);
  const [setting, setSetting] = useState(false);
  const [failed, setFailed] = useState(false);
  const next = nextPeriod(def, clock.period);
  const period = words.period(clock.period);
  /** The periods that every match has are played, or the last one is. */
  const regular = clock.period >= def.periods.count;

  async function save(op: ClockOp): Promise<boolean> {
    setFailed(false);
    const saved = await once('clock', () => act({ kind: 'clock', ...op }));
    if (saved === false) setFailed(true);
    if (saved !== true) return false;
    setEnding(null);
    setSetting(false);
    return true;
  }
  /** The clock at this moment, changed. */
  const now = (change: Partial<ClockOp>): ClockOp => {
    const at = Date.now();
    const { running, periodEnded } = clock;
    const { elapsedMs } = clockAt(def, clock, at);
    return { period: clock.period, running, periodEnded, elapsedMs, at, ...change };
  };
  const start = (number: number): Promise<boolean> =>
    save(now({ period: number, running: true, periodEnded: false, elapsedMs: 0 }));
  const error = failed ? t('mobile.live.unsaved') : null;

  if (clock.period === 0) {
    return <Button label={t('mobile.clock.start')} onPress={() => void start(1)} />;
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {clock.periodEnded ? (
        next !== null && (
          <Button
            kind={regular ? 'secondary' : 'primary'}
            label={
              next === def.periods.count + 1
                ? t('mobile.clock.startExtra')
                : t('mobile.clock.startPeriod', { period: words.period(next) })
            }
            onPress={() => void start(next)}
          />
        )
      ) : (
        <>
          <Button
            kind={clock.running ? 'secondary' : 'primary'}
            label={t(clock.running ? 'mobile.clock.pause' : 'mobile.clock.continue')}
            onPress={() => void save(now({ running: !clock.running }))}
          />
          <Button
            kind="secondary"
            label={t('mobile.clock.end', { period })}
            onPress={() => setEnding(now({ running: false, periodEnded: true }))}
          />
        </>
      )}
      <FinishMatch
        view={view}
        words={words}
        main={regular && clock.periodEnded}
        extra={
          regular && clock.periodEnded && next !== null ? { error, start: () => start(next) } : null
        }
      />
      <Button kind="secondary" label={t('mobile.clock.set')} onPress={() => setSetting(true)} />
      {ending && (
        <ConfirmSheet
          visible
          title={t('mobile.clock.endTitle', { period })}
          text={t('mobile.clock.endText', {
            time: clockAt(def, { ...clock, ...ending, anchorAt: 0 }, 0).label,
          })}
          error={error}
          choices={[{ label: t('mobile.clock.endYes'), onPress: () => void save(ending) }]}
          cancelLabel={t('common.cancel')}
          onCancel={() => {
            setEnding(null);
            setFailed(false);
          }}
        />
      )}
      {setting && (
        <SheetSteps>
          <SetClock
            def={def}
            clock={clock}
            period={period}
            error={error}
            onSet={(time) => void save(now(time))}
            onCancel={() => {
              setSetting(false);
              setFailed(false);
            }}
          />
        </SheetSteps>
      )}
    </View>
  );
}

/** Time played in the period when the clock shows this; null when it cannot show it. */
function elapsedOf(def: SportDefinition, period: number, shownMs: number): number | null {
  const { startMs, lengthMs } = periodWindow(def, period);
  const elapsedMs = def.clock === 'down' ? lengthMs - shownMs : shownMs - startMs;
  return elapsedMs < 0 ? null : elapsedMs;
}

/** Asks what the clock should show, then whether that is right. */
function SetClock(props: {
  def: SportDefinition;
  clock: ClockState;
  period: string;
  error: string | null;
  /** The time that was entered, and when that was. */
  onSet: (time: { elapsedMs: number; at: number }) => void;
  onCancel: () => void;
}) {
  const { def, clock, period, error, onSet, onCancel } = props;
  const { t } = useI18n();
  const [[minutes, seconds], setFields] = useState(
    () => clockAt(def, clock, Date.now()).label.split(':') as [string, string],
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<{
    time: { elapsedMs: number; at: number };
    from: string;
    to: string;
  } | null>(null);

  function check(): void {
    if (!/^\d{1,3}$/.test(minutes) || !/^[0-5]?\d$/.test(seconds)) {
      return setProblem(t('mobile.clock.invalid'));
    }
    const elapsedMs = elapsedOf(def, clock.period, (Number(minutes) * 60 + Number(seconds)) * 1000);
    if (elapsedMs === null) {
      const first = clockAt(def, { ...clock, running: false, elapsedMs: 0 }, 0).label;
      return setProblem(t('mobile.clock.tooEarly', { period, time: first }));
    }
    setProblem(null);
    const at = Date.now();
    setAsking({
      time: { elapsedMs, at },
      from: clockAt(def, clock, at).label,
      to: `${minutes.padStart(2, '0')}:${seconds.padStart(2, '0')}`,
    });
  }

  if (asking) {
    return (
      <ConfirmSheet
        visible
        title={t('mobile.clock.set')}
        text={t('mobile.clock.setText', { from: asking.from, to: asking.to })}
        error={error}
        choices={[{ label: t('mobile.clock.setYes'), onPress: () => onSet(asking.time) }]}
        cancelLabel={t('common.cancel')}
        onCancel={onCancel}
      />
    );
  }
  return (
    <Sheet title={t('mobile.clock.setTitle', { period })} onClose={onCancel}>
      {problem && <Banner tone="error" text={problem} />}
      <TextField
        label={t('mobile.clock.minutes')}
        value={minutes}
        onChangeText={(text) => setFields([text.trim(), seconds])}
        keyboardType="number-pad"
        selectTextOnFocus
      />
      <TextField
        label={t('mobile.clock.seconds')}
        value={seconds}
        onChangeText={(text) => setFields([minutes, text.trim()])}
        keyboardType="number-pad"
        selectTextOnFocus
      />
      <Button label={t('mobile.clock.use')} onPress={check} />
      <Button kind="secondary" label={t('common.cancel')} onPress={onCancel} />
    </Sheet>
  );
}
