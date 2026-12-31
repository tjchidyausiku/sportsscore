import { clockWords, type Translator } from '@ss/i18n';
import { verificationOf, type PublicFixture } from '@ss/sdk';
import { sportOf } from '@/lib/sports';

type Match = Pick<PublicFixture, 'status' | 'kickoffAt' | 'sport' | 'live' | 'verification'>;

const NEUTRAL = 'bg-slate-200 text-slate-800';

/**
 * "Live, 2nd half", or "Live" while nobody keeps the clock. Never the minute, nor that the
 * clock is paused: the page may be kept, and would soon be wrong.
 */
function liveText({ sport, live }: Match, t: Translator): string {
  const rules = sportOf(sport);
  if (!live || live.period < 1 || !rules) return t('fixtures.status.LIVE');
  return t('public.livePeriod', { period: clockWords(t, rules, { ...live, running: true }) });
}

/** What to say about a match besides its date and score; null when those say it all. */
function note(match: Match, t: Translator): { text: string; className: string } | null {
  const { status, kickoffAt } = match;
  if (status === 'COMPLETED') return null;
  if (status === 'SCHEDULED') {
    if (Date.parse(kickoffAt) > Date.now()) return null;
    return { text: t('public.awaitingResult'), className: NEUTRAL };
  }
  if (status === 'LIVE') return { text: liveText(match, t), className: 'bg-red-700 text-white' };
  const className = {
    POSTPONED: 'bg-amber-100 text-amber-900',
    CANCELLED: 'bg-red-100 text-red-900',
    ABANDONED: 'bg-red-100 text-red-900',
  }[status];
  return { text: t(`fixtures.status.${status}`), className };
}

/**
 * `detailed`: the match stands alone, so a finished one also says that its result is confirmed.
 * A list says only what may still change.
 */
export function MatchStatus({
  fixture,
  detailed = false,
  t,
}: {
  fixture: Match;
  detailed?: boolean;
  t: Translator;
}) {
  const look = 'rounded px-2 py-0.5 text-xs font-semibold';
  if (fixture.status === 'COMPLETED') {
    const verification = verificationOf(fixture);
    if (!verification || (!detailed && verification === 'confirmed')) return null;
    return (
      <span className={`${look} ${NEUTRAL}`}>
        {detailed ? (
          `${t('public.fullTime')} · `
        ) : (
          <span className="sr-only">{`${t('public.fullTime')}, `}</span>
        )}
        {t(`public.${verification}`)}
      </span>
    );
  }
  const badge = note(fixture, t);
  if (!badge) return null;
  return <span className={`${look} ${badge.className}`}>{badge.text}</span>;
}
