'use client';

import { formatMatchCode } from '@ss/core';
import { createTranslator, type Locale } from '@ss/i18n';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useRef, useState } from 'react';
import type { QrPicture } from '@/lib/match-code';

/** What the action hands back. The code is in the answer that made it, and never again. */
export interface CodeState {
  error?: string;
  made?: { code: string; qr: QrPicture };
}

interface Props {
  locale: Locale;
  /** The Server Action, bound to the match and the team. */
  action: (change: 'new' | 'cancel') => Promise<CodeState>;
  team: string;
  /** "Dynamos vs CAPS", for the printed page. */
  match: string;
  /** Until when a code of this match works, as text. */
  until: string;
  hasCode: boolean;
  /** How many people have joined for the team. */
  joined: number;
}

/** The match code of one team: makes it, shows it once, and ends it after asking. */
export function MatchCode({ locale, action, team, match, until, hasCode, joined }: Props) {
  const t = createTranslator(locale);
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [{ error, made }, change, pending] = useActionState(
    async (before: CodeState, form: FormData): Promise<CodeState> => {
      const next = await action(form.get('change') === 'cancel' ? 'cancel' : 'new');
      setAsking(false);
      // Nothing was changed, so the code on the screen still works.
      return next.error ? { ...before, error: next.error } : next;
    },
    {},
  );
  const people = t(`matchCode.joined.${joined === 0 ? 'none' : joined === 1 ? 'one' : 'many'}`, {
    count: joined,
  });
  // The code goes when its maker may no longer make one; whoever joined with it stays.
  const canEnd = hasCode || joined > 0;
  const words = hasCode ? 'cancel' : 'end';
  return (
    <form
      action={change}
      role="group"
      aria-label={team}
      className={`flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-4 ${made ? 'print-only' : ''}`}
    >
      <h4 className="font-medium">{team}</h4>
      {error && (
        <p role="alert" className="alert">
          {t(error)}
        </p>
      )}
      {made && <Card locale={locale} made={made} match={match} until={until} />}
      <div className="flex flex-col gap-3 print:hidden">
        <p className="text-sm">
          {hasCode
            ? `${t('matchCode.has', { until })} ${people}`
            : joined > 0
              ? `${t('matchCode.none')} ${people}`
              : t('matchCode.none')}
        </p>
        {asking ? (
          <Question text={t(`matchCode.${words}Ask`, { team })} people={people}>
            <button type="submit" name="change" value="cancel" className="btn" disabled={pending}>
              {t(`matchCode.${words}Yes`)}
            </button>
            <button type="button" className="btn-secondary" onClick={() => setAsking(false)}>
              {t(`matchCode.${words}No`)}
            </button>
          </Question>
        ) : (
          <>
            {hasCode && <p className="text-sm text-slate-600">{t('matchCode.newHint')}</p>}
            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                name="change"
                value="new"
                className="btn-secondary"
                disabled={pending}
              >
                {t(hasCode ? 'matchCode.new' : 'matchCode.get')}
              </button>
              {canEnd && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={pending}
                  onClick={() => {
                    setAsking(true);
                    // Somebody may have joined since the page was opened.
                    router.refresh();
                  }}
                >
                  {t(`matchCode.${words}`)}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </form>
  );
}

/** What the stand-in gets, on the screen or on paper. */
function Card({
  locale,
  made: { code, qr },
  match,
  until,
}: {
  locale: Locale;
  made: NonNullable<CodeState['made']>;
  match: string;
  until: string;
}) {
  const t = createTranslator(locale);
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="text-sm font-medium print:hidden">
        {t('matchCode.once')}
      </p>
      <p className="hidden print:block">{match}</p>
      <div className="flex flex-wrap items-center gap-6">
        <svg
          role="img"
          aria-label={t('matchCode.qr', { code: formatMatchCode(code) })}
          viewBox={`0 0 ${qr.size} ${qr.size}`}
          shapeRendering="crispEdges"
          className="h-56 w-56 shrink-0 [forced-color-adjust:none]"
        >
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.path} fill="#000" />
        </svg>
        <p
          data-testid="match-code"
          className="font-mono text-4xl font-semibold tracking-wider whitespace-nowrap"
        >
          {formatMatchCode(code)}
        </p>
      </div>
      <p className="text-sm">{t('matchCode.howTo', { until })}</p>
    </div>
  );
}

function Question({
  text,
  people,
  children,
}: {
  text: string;
  people: string;
  children: React.ReactNode;
}) {
  // The button that was pressed is gone, and the focus with it.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <>
      <div ref={ref} tabIndex={-1} role="alert" className="alert flex flex-col gap-1">
        <p className="font-semibold">{people}</p>
        <p>{text}</p>
      </div>
      <div className="flex flex-wrap gap-3">{children}</div>
    </>
  );
}
