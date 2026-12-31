import type { Translator } from '@ss/i18n';
import type { SideResult } from '@ss/sdk';
import { useEffect, useRef } from 'react';
import type { MatchQuestion as Question } from '@/lib/forms';
import type { MatchChange } from '@/lib/match-guard';
import { scorerText } from '@/lib/scorer-text';

/** A side of the match: its heading and what its result counts, already translated. */
export interface ResultSide {
  side: 'home' | 'away';
  legend: string;
  fields: { name: string; label: string }[];
}

const CONFIRM = {
  save: 'fixtures.scoringConfirm',
  clear: 'fixtures.clearConfirm',
  abandon: 'fixtures.abandonConfirm',
} as const satisfies Record<MatchChange, string>;

/** What a change of a match would undo, for the form that asks. Holds its hidden answer. */
export function MatchQuestion({
  change,
  question,
  sides,
  t,
}: {
  change: MatchChange;
  question: Question;
  sides: readonly ResultSide[];
  t: Translator;
}) {
  const { scorers, changed, confirm, home, away, loses, openFlags } = question;
  // The button that was pressed is gone, and the focus with it.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [question]);
  const line = ({ side, legend, fields }: ResultSide, result: SideResult | null) => (
    <li key={side}>
      {t('fixtures.resultSide', {
        team: legend,
        values: fields
          .filter(({ name }) => result?.[name] !== undefined)
          .map(({ name, label }) =>
            t('fixtures.resultField', { label, value: result?.[name] ?? '' }),
          )
          .join(', '),
      })}
    </li>
  );
  const shown = home && away && (changed || change === 'clear');
  return (
    <div ref={ref} tabIndex={-1} role="alert" className="alert flex max-w-2xl flex-col gap-1">
      {scorers.length > 0 && <p className="font-semibold">{scorerText(scorers, t)}</p>}
      {scorers.length > 0 && change === 'save' && <p>{t('fixtures.scoringWarning')}</p>}
      {change === 'abandon' && <p>{t('fixtures.abandonWarning')}</p>}
      {changed && (
        <p className="font-semibold">
          {t(shown ? 'fixtures.resultChanged' : 'fixtures.resultRemoved')}
        </p>
      )}
      {shown && <ul>{sides.map((side) => line(side, side.side === 'home' ? home : away))}</ul>}
      {shown && (
        <p>{t(change === 'clear' ? 'fixtures.clearWarning' : 'fixtures.resultReplaced')}</p>
      )}
      {loses.events && <p>{t('fixtures.losesEvents')}</p>}
      {(loses.stats || loses.signOffs) && (
        <p>
          {t(
            loses.stats && loses.signOffs
              ? 'fixtures.losesBoth'
              : loses.stats
                ? 'fixtures.losesStats'
                : 'fixtures.losesSignOffs',
          )}
        </p>
      )}
      {loses.referee && <p>{t('fixtures.losesReferee')}</p>}
      {loses.agreement && (
        <p>{t(loses.agreement === 'league' ? 'fixtures.losesLeague' : 'fixtures.losesTeams')}</p>
      )}
      {openFlags > 0 && (
        <p>
          {t(openFlags === 1 ? 'fixtures.openFlags.one' : 'fixtures.openFlags.many', {
            count: openFlags,
          })}
        </p>
      )}
      <input type="hidden" name="confirm" value={confirm} />
    </div>
  );
}

/** The button that sends the answer, and the way out: a fresh page, so that nothing is kept. */
export function QuestionButtons({
  change,
  cancelHref,
  pending,
  t,
}: {
  change: MatchChange;
  cancelHref: string;
  pending: boolean;
  t: Translator;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="submit" className="btn" disabled={pending}>
        {t(CONFIRM[change])}
      </button>
      <a className="btn-secondary" href={cancelHref}>
        {t('common.cancel')}
      </a>
    </div>
  );
}
