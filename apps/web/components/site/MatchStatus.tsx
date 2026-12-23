import type { Translator } from '@ss/i18n';
import type { PublicFixture } from '@ss/sdk';

/** What to say about a match besides its date and score; null when those say it all. */
function note(
  { status, kickoffAt }: Pick<PublicFixture, 'status' | 'kickoffAt'>,
  t: Translator,
): { text: string; className: string } | null {
  if (status === 'COMPLETED') return null;
  if (status === 'SCHEDULED') {
    if (Date.parse(kickoffAt) > Date.now()) return null;
    return { text: t('public.awaitingResult'), className: 'bg-slate-200 text-slate-800' };
  }
  const className = {
    LIVE: 'bg-red-700 text-white',
    POSTPONED: 'bg-amber-100 text-amber-900',
    CANCELLED: 'bg-red-100 text-red-900',
    ABANDONED: 'bg-red-100 text-red-900',
  }[status];
  return { text: t(`fixtures.status.${status}`), className };
}

export function MatchStatus({
  fixture,
  t,
}: {
  fixture: Pick<PublicFixture, 'status' | 'kickoffAt'>;
  t: Translator;
}) {
  const badge = note(fixture, t);
  if (!badge) return null;
  return (
    <span className={`rounded px-2 py-0.5 text-xs font-semibold ${badge.className}`}>
      {badge.text}
    </span>
  );
}
