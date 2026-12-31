import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useI18n } from '@/i18n';
import { Banner, Button, ListRow, Sheet, SheetSteps, Text } from '@/ui';
import { EventCorrection } from './EventEditor';
import { isOurs } from './openMatch';
import { eventInTheWay, nextPeriod } from './rules';
import { useOnce } from './useOnce';
import type { MatchView } from './useMatch';
import type { Words } from './words';

export interface FinishMatchProps {
  view: MatchView;
  words: Words;
  /** It is what comes next. */
  main: boolean;
  /** The match has a result already, which only a new finish changes. */
  again?: boolean;
  /** Starts the next extra time; false when that failed. Null when none can start now. */
  extra: { start: () => Promise<boolean>; error: string | null } | null;
}

/** Ends the match for good, after a question that shows its score. */
export function FinishMatch(props: FinishMatchProps) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button
        kind={props.main ? 'primary' : 'secondary'}
        label={t(props.again ? 'mobile.finish.again' : 'mobile.finish.button')}
        onPress={() => setAsking(true)}
      />
      {asking && (
        <SheetSteps>
          <Finishing {...props} onClose={() => setAsking(false)} />
        </SheetSteps>
      )}
    </>
  );
}

function Finishing(props: FinishMatchProps & { onClose: () => void }) {
  const { view, words, again = false, extra, onClose } = props;
  const { pack, def, act, sync, mine } = view;
  // What others have unsent is not in a result, so the next one is made without it.
  const match = again ? view.own : view.match;
  const score = again ? words.scoreOf(match.score) : words.score;
  const { t } = useI18n();
  const router = useRouter();
  const once = useOnce();
  const [error, setError] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const page = `/scoring/${pack.orgId}/${pack.fixture.id}` as const;
  const cancel = <Button kind="secondary" label={t('common.cancel')} onPress={onClose} />;

  async function finish(): Promise<void> {
    setError(null);
    const saved = await once(
      'finish',
      () => act({ kind: 'finish', at: Date.now() }),
      (err) => setError(words.failure(err)),
    );
    if (saved !== true) return;
    // The report is what asked.
    if (again) onClose();
    else router.replace(`${page}/report`);
  }

  const { clock } = match;
  const lastPeriod = clock.period >= def.periods.count;
  if (match.problem === 'results.drawNotAllowed') {
    const level = again
      ? 'mobile.finish.levelAgain'
      : extra
        ? 'mobile.finish.levelExtra'
        : lastPeriod && !clock.periodEnded && nextPeriod(def, clock.period) !== null
          ? 'mobile.finish.levelEnd'
          : 'mobile.finish.level';
    return (
      <Sheet title={t('mobile.finish.levelTitle')} onClose={onClose}>
        <Text kind="strong">{score}</Text>
        <Text>{t(level)}</Text>
        {extra?.error && <Banner tone="error" text={extra.error} />}
        {extra && (
          <Button
            label={t('mobile.clock.startExtra')}
            onPress={() => void extra.start().then((started) => started && onClose())}
          />
        )}
        {cancel}
      </Sheet>
    );
  }

  if (match.problem !== null) {
    const event = eventInTheWay(def, match);
    if (event && correcting) {
      return (
        <EventCorrection
          key={event.seq}
          view={view}
          words={words}
          event={event}
          onClose={() => setCorrecting(false)}
        />
      );
    }
    return (
      <Sheet title={t('mobile.finish.problemTitle')} onClose={onClose}>
        <Text>{words.reason(match.problem)}</Text>
        {event && <ListRow title={words.event(event)} subtitle={words.team(event.side)} />}
        {event &&
          (!event.mine ? (
            <Text>{t('mobile.finish.otherTeam', { team: words.team(event.side) })}</Text>
          ) : isOurs(event, mine) ? (
            <Button label={t('mobile.finish.correct')} onPress={() => setCorrecting(true)} />
          ) : (
            <Text>{t('mobile.finish.notOurs')}</Text>
          ))}
        <Button
          kind="secondary"
          label={t('mobile.match.lineups')}
          onPress={() => {
            onClose();
            router.navigate(`${page}/lineups`);
          }}
        />
        {cancel}
      </Sheet>
    );
  }

  // The clock of a match that is over says nothing about it.
  const early = !again && (!lastPeriod || !clock.periodEnded);
  const signed = match.signOffs.map(({ role }) => words.role(role)).join(', ');
  return (
    <Sheet title={t(again ? 'mobile.finish.againTitle' : 'mobile.finish.title')} onClose={onClose}>
      <Text kind="heading">{score}</Text>
      {!again && <Text>{words.clock(clock)}</Text>}
      {again && <Text>{t('mobile.finish.againText')}</Text>}
      {signed !== '' && <Banner tone="warning" text={t('mobile.finish.clears', { who: signed })} />}
      {early && <Banner tone="warning" text={t('mobile.finish.early')} />}
      {sync.waiting > 0 && (
        <Banner
          tone="warning"
          text={t(sync.waiting === 1 ? 'mobile.finish.waiting.one' : 'mobile.finish.waiting.many', {
            count: sync.waiting,
          })}
        />
      )}
      {sync.others > 0 && (
        <Banner
          tone="warning"
          text={t(again ? 'mobile.finish.othersAgain' : 'mobile.finish.others')}
        />
      )}
      {error && <Banner tone="error" text={error} />}
      <Button label={t('mobile.finish.yes')} onPress={() => void finish()} />
      {cancel}
    </Sheet>
  );
}
