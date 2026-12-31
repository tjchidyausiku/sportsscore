import type { Locale, Translator } from '@ss/i18n';
import type { FormState } from '@/lib/forms';
import type { FlagItem } from '@/lib/match-flags';
import { FlagDecision } from './FlagDecision';

/** What the teams of a match disagree about. `decide`: only for who may settle it. */
export function MatchFlags(props: {
  locale: Locale;
  flags: FlagItem[];
  decide: ((flagId: string) => (state: FormState, form: FormData) => Promise<FormState>) | null;
  t: Translator;
}) {
  const { locale, flags, decide, t } = props;
  return (
    <section aria-labelledby="flags" className="flex max-w-2xl flex-col gap-3">
      <h3 id="flags" className="font-medium">
        {t('fixtures.flags')}
      </h3>
      <ul className="flex flex-col divide-y divide-slate-200 text-sm">
        {flags.map((flag) => (
          <li
            key={flag.id}
            className="flex flex-col gap-2 py-3 [overflow-wrap:anywhere] first:pt-0 last:pb-0"
          >
            <p id={`flag-${flag.id}`} className="font-semibold">
              {flag.text}
            </p>
            {flag.note !== null && <p>{t('fixtures.flagNote', { note: flag.note })}</p>}
            <p className="text-slate-600">{flag.ended ?? t('fixtures.flagOpen')}</p>
            {decide && flag.ended === null && (
              <FlagDecision
                locale={locale}
                flag={flag}
                action={decide(flag.id)}
                describedBy={`flag-${flag.id}`}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
