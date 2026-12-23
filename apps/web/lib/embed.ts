/** Widgets for other websites: what both the browser and the server need to know. */

export const WIDGETS = ['table', 'fixtures', 'results', 'countdown', 'scoreboard'] as const;
export type Widget = (typeof WIDGETS)[number];

export function isWidget(value: string): value is Widget {
  return (WIDGETS as readonly string[]).includes(value);
}

/** What a widget tells the page around it. public/embed.js knows both names too. */
export const HEIGHT_MESSAGE = 'sportsscore:height';
/** What embed.js asks, in case it came too late for the first one. */
export const MEASURE_MESSAGE = 'sportsscore:measure';

/** For links in a widget: its frame can't show the site, which refuses to be framed. */
export const NEW_TAB = { target: '_blank', rel: 'noopener' } as const;

export interface WidgetOptions {
  /** The address of the public site, e.g. `https://harare.example.com`. */
  siteUrl: string;
  widget: Widget;
  /** Ids. Without them: the whole site, or for a table the first current division. */
  division?: string;
  team?: string;
}

export function widgetUrl({ siteUrl, widget, division, team }: WidgetOptions): string {
  if (!isWidget(widget)) throw new TypeError(`Unknown widget: ${String(widget)}`);
  const url = new URL(`/embed/${widget}`, siteUrl);
  if (division) url.searchParams.set('division', division);
  if (team) url.searchParams.set('team', team);
  return url.href;
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escaped = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char] as string);

/** The HTML that shows a widget on another website. `title` names it for screen readers. */
export function embedSnippet({ title, ...options }: WidgetOptions & { title: string }): string {
  const src = escaped(widgetUrl(options));
  const script = escaped(new URL('/embed.js', options.siteUrl).href);
  return (
    `<iframe data-sportsscore src="${src}" title="${escaped(title)}" width="100%" height="400" style="border:0" loading="lazy"></iframe>\n` +
    `<script async src="${script}"></script>`
  );
}
