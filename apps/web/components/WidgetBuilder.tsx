'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useEffect, useRef, useState } from 'react';
import { embedSnippet, isWidget, WIDGETS, widgetUrl, type Widget } from '@/lib/embed';
import { useHydrated } from '@/lib/use-hydrated';

export interface WidgetChoice {
  widget: Widget;
  /** Ids; empty for none. */
  division: string;
  team: string;
}

interface Props {
  locale: Locale;
  siteUrl: string;
  /** By season, each group named after its competition and season. */
  divisions: { label: string; options: { id: string; name: string }[] }[];
  teams: { id: string; name: string }[];
  /** What each widget's iframe is called on the other website. */
  titles: Record<Widget, string>;
  initial: WidgetChoice;
}

/**
 * Chooses a widget, shows it, and gives the code for another website. Without
 * JavaScript the form asks the server for the page with the choice made.
 */
export function WidgetBuilder({ locale, siteUrl, divisions, teams, titles, initial }: Props) {
  const t = createTranslator(locale);
  const hydrated = useHydrated();
  const form = useRef<HTMLFormElement>(null);
  const [{ widget, division, team }, setChoice] = useState(initial);
  const [copied, setCopied] = useState<{ code: string; ok: boolean } | null>(null);

  function readChoice() {
    if (!form.current) return;
    const { elements } = form.current;
    const value = (name: string) => (elements.namedItem(name) as HTMLSelectElement).value;
    const chosen = value('widget');
    if (isWidget(chosen)) {
      setChoice({ widget: chosen, division: value('division'), team: value('team') });
    }
  }
  // Something may have been chosen before this ran, or put back by the browser.
  useEffect(readChoice, []);

  const isTable = widget === 'table';
  const options = { siteUrl, widget, division, team: isTable ? '' : team };
  const code = embedSnippet({ ...options, title: titles[widget] });
  const src = widgetUrl(options);
  const result = copied?.code === code ? copied : null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied({ code, ok: true });
    } catch {
      setCopied({ code, ok: false });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form
        ref={form}
        method="get"
        aria-label={t('widgets.choose')}
        className="flex flex-col gap-4"
        onChange={readChoice}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="field min-w-0">
            {t('widgets.widget')}
            <select name="widget" className="input w-full" defaultValue={initial.widget}>
              {WIDGETS.map((name) => (
                <option key={name} value={name}>
                  {t(`widgets.widget.${name}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="field min-w-0">
            {t('public.division')}
            <select name="division" className="input w-full" defaultValue={initial.division}>
              <option value="">
                {t(isTable ? 'widgets.firstDivision' : 'public.allDivisions')}
              </option>
              {divisions.map((group) => (
                <optgroup key={group.options[0]?.id} label={group.label}>
                  {group.options.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="field min-w-0">
            {t('standings.team')}
            <select
              name="team"
              className="input w-full disabled:bg-slate-100 disabled:text-slate-500"
              defaultValue={initial.team}
              // Without JavaScript nothing would enable it again.
              disabled={hydrated && isTable}
            >
              <option value="">{t('public.allTeams')}</option>
              {teams.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-slate-600">{t('widgets.choiceHint')}</p>
        <noscript>
          <button type="submit" className="btn">
            {t('widgets.show')}
          </button>
        </noscript>
      </form>

      <section aria-labelledby="code-heading" className="flex flex-col items-start gap-3">
        <h3 id="code-heading" className="font-medium">
          {t('widgets.code')}
        </h3>
        <p id="code-hint" className="text-sm text-slate-600">
          {t('widgets.codeHint')}
        </p>
        <textarea
          readOnly
          rows={6}
          aria-labelledby="code-heading"
          aria-describedby="code-hint"
          className="input w-full font-mono text-xs break-all"
          value={code}
          onFocus={(event) => event.currentTarget.select()}
        />
        <div className="flex flex-wrap items-center gap-3">
          {hydrated && (
            <button type="button" className="btn" onClick={() => void copy()}>
              {t('widgets.copy')}
            </button>
          )}
          <p
            role="status"
            className={`text-sm ${result?.ok === false ? 'text-red-800' : 'text-emerald-800'}`}
          >
            {result && t(result.ok ? 'widgets.copied' : 'widgets.copyFailed')}
          </p>
        </div>
      </section>

      <section aria-labelledby="preview-heading" className="flex flex-col gap-3">
        <h3 id="preview-heading" className="font-medium">
          {t('widgets.preview')}
        </h3>
        {/* Another choice is another iframe, which starts at its first height again. */}
        <iframe
          key={src}
          data-sportsscore=""
          src={src}
          title={titles[widget]}
          width="100%"
          height="400"
          style={{ border: 0 }}
        />
        <script async src="/embed.js" />
      </section>
    </div>
  );
}
