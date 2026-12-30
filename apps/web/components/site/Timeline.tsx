import type { Translator } from '@ss/i18n';
import type { PublicTimelineEvent } from '@ss/sdk';

/** An event of a match. Only the workspace is given those that were corrected. */
export type TimelineItem = PublicTimelineEvent & { corrected?: boolean };

/** The players of an event, as far as they may be named. */
function players(event: PublicTimelineEvent, t: Translator): string | null {
  const first = event.player?.name;
  const second = event.secondaryPlayer?.name;
  if (event.type === 'substitution' && event.labelKey) {
    // The second player comes on for the first.
    const on = second && t('public.subOn', { player: second });
    const off = first && t('public.subOff', { player: first });
    return [on, off].filter(Boolean).join(', ') || null;
  }
  // The only other second player a sport records is an assist.
  const assist = second && (event.labelKey ? t('public.assist', { player: second }) : second);
  return [first, assist].filter(Boolean).join(', ') || null;
}

/** What happened in a match, in order. Without a name, an event shows with its team only. */
export function Timeline({
  events,
  home,
  away,
  t,
}: {
  events: TimelineItem[];
  /** The teams' names as shown. */
  home: string;
  away: string;
  t: Translator;
}) {
  return (
    <ol className="divide-y divide-slate-200 text-sm">
      {events.map((event, i) => {
        const names = players(event, t);
        return (
          // Events carry no id, and never change order on a page.
          <li key={i} className="flex gap-3 py-2 first:pt-0 last:pb-0">
            <span className="w-10 shrink-0 text-right font-semibold tabular-nums">
              {event.added > 0
                ? t('public.minuteAdded', { minute: event.minute, added: event.added })
                : t('public.minute', { minute: event.minute })}
            </span>
            <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
              <span>
                <span className="font-semibold">{t(event.labelKey ?? 'public.event')}</span>
                {names && ` · ${names}`}
              </span>
              <span className="text-xs text-slate-600">{event.side === 'home' ? home : away}</span>
              {event.corrected && (
                <span className="text-xs font-medium text-amber-900">
                  {t('fixtures.corrected')}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
