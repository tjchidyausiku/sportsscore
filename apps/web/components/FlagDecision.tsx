'use client';

import { createTranslator, type Locale, type Translator } from '@ss/i18n';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useRef, useState } from 'react';
import type { FormState } from '@/lib/forms';
import type { Choice, FlagItem, MissingFields } from '@/lib/match-flags';
import { useHydrated } from '@/lib/use-hydrated';
import { FormSelect } from './FormSelect';

type Outcome = 'upheld' | 'dismissed';

/** The buttons, and what each one asks before it decides. */
const WORDS = {
  wrong: {
    upheld: ['fixtures.flagUphold', 'fixtures.flagUpholdAsk', 'fixtures.flagUpholdYes'],
    dismissed: ['fixtures.flagStands', 'fixtures.flagStandsAsk', 'fixtures.flagStandsYes'],
  },
  missing: {
    upheld: ['fixtures.flagAdd', 'fixtures.flagAddAsk', 'fixtures.flagAdd'],
    dismissed: ['fixtures.flagNothing', 'fixtures.flagNothingAsk', 'fixtures.flagNothingYes'],
  },
} as const;
const OUTCOMES = ['upheld', 'dismissed'] as const;

interface Props {
  locale: Locale;
  flag: FlagItem;
  /** The Server Action, bound to the flag. */
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** The id of the text that says what the flag is about. */
  describedBy: string;
}

/** An admin settles what two teams disagree about. It is final, so it asks first. */
export function FlagDecision({ locale, flag, action, describedBy }: Props) {
  const t = createTranslator(locale);
  const router = useRouter();
  const hydrated = useHydrated();
  const [asking, setAsking] = useState<Outcome | null>(null);
  // Without knowing the action, it cannot be added here.
  const offered = OUTCOMES.filter(
    (outcome) => flag.kind === 'wrong' || outcome === 'dismissed' || flag.missing,
  );
  if (asking) {
    return (
      <Question
        t={t}
        flag={flag}
        outcome={asking}
        action={action}
        describedBy={describedBy}
        onCancel={() => {
          setAsking(null);
          // Somebody else may have settled it.
          router.refresh();
        }}
      />
    );
  }
  return (
    <div className="flex flex-wrap gap-3">
      {offered.map((outcome) => (
        <button
          key={outcome}
          type="button"
          className="btn-secondary"
          disabled={!hydrated}
          aria-describedby={describedBy}
          onClick={() => setAsking(outcome)}
        >
          {t(WORDS[flag.kind][outcome][0])}
        </button>
      ))}
    </div>
  );
}

function Question(props: {
  t: Translator;
  flag: FlagItem;
  outcome: Outcome;
  action: Props['action'];
  describedBy: string;
  onCancel: () => void;
}) {
  const { t, flag, outcome, action, describedBy, onCancel } = props;
  const [{ error, values }, formAction, pending] = useActionState(action, {});
  const [, ask, yes] = WORDS[flag.kind][outcome];
  // The button that was pressed is gone, and the focus with it.
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form action={formAction} aria-describedby={describedBy} className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="alert">
          {t(error)}
        </p>
      )}
      <p ref={ref} tabIndex={-1} className="text-sm">
        {t(ask, { team: flag.team })}
      </p>
      <input type="hidden" name="outcome" value={outcome} />
      {outcome === 'upheld' && flag.missing && (
        <Missing t={t} fields={flag.missing} values={values ?? {}} />
      )}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className="btn" disabled={pending}>
          {t(yes)}
        </button>
        <button type="button" className="btn-secondary" disabled={pending} onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** What is missing, as the flag says until the admin corrects it, and who did it. */
function Missing(props: { t: Translator; fields: MissingFields; values: Record<string, string> }) {
  const { t, fields, values } = props;
  const { actions, periods, players, positions, filled } = fields;
  const [type, setType] = useState(filled.type);
  const action = actions.find((choice) => choice.value === type);
  // Whoever gave an assist did not come on: the answer belongs to the action it was given for.
  const isSame = values.type === undefined || values.type === type;
  /** `none`: the first answer, for one that nobody has given yet. */
  const select = (
    name: string,
    label: string,
    choices: Choice[],
    {
      none,
      fallback = '',
      kept = true,
      onChange,
    }: {
      none?: string;
      fallback?: string;
      /** What was entered before is still an answer to this. */
      kept?: boolean;
      onChange?: (value: string) => void;
    },
  ) => (
    <label className="field" key={`${name} ${label}`}>
      {label}
      <FormSelect
        name={name}
        defaultValue={(kept && values[name]) || fallback}
        onChange={(e) => onChange?.(e.target.value)}
      >
        {none !== undefined && <option value="">{none}</option>}
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </FormSelect>
    </label>
  );
  const none = (needed: boolean) => t(needed ? 'mobile.edit.choose' : 'fixtures.flagNobody');
  const number = (name: 'minute' | 'added', label: string) => (
    <label className="field">
      {label}
      <input
        className="input"
        name={name}
        inputMode="numeric"
        maxLength={3}
        defaultValue={values[name] ?? filled[name]}
      />
    </label>
  );
  return (
    <>
      {select('type', t('mobile.edit.type'), actions, { fallback: filled.type, onChange: setType })}
      {select('playerId', t('mobile.edit.player'), players, {
        none: none(action?.needsPlayer ?? false),
      })}
      {action?.second &&
        select('secondaryPlayerId', action.second.label, players, {
          none: none(action.second.needed),
          kept: isSame,
        })}
      {action?.setsPosition &&
        select('position', t('mobile.edit.position'), positions, { none: none(true) })}
      {select('period', t('fixtures.flagPeriod'), periods, { fallback: filled.period })}
      {number('minute', t('mobile.edit.minute'))}
      {number('added', t('mobile.edit.added'))}
    </>
  );
}
