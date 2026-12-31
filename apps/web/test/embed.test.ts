import { readFileSync } from 'node:fs';
import { createTranslator } from '@ss/i18n';
import type { PublicCompetition, PublicFixture, PublicStandings } from '@ss/sdk';
import { NextRequest } from 'next/server';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmbedPage from '../app/embed/[slug]/[widget]/page';
import { embedSnippet, WIDGETS, type Widget } from '../lib/embed';
import { loadWidget } from '../lib/embed-data';
import { clearSharedCaches } from '../lib/shared-cache';
import { serveSite } from '../lib/site-routing';
import { fixture, SITE, team } from './site-fixtures';

const t = createTranslator('en');
const HOUR = 60 * 60 * 1000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

const season = (id: string, current: boolean, divisions: string[]) => ({
  id,
  name: id,
  startsOn: '2026-01-01',
  endsOn: '2026-12-31',
  current,
  divisions: divisions.map((d) => ({ id: d, name: `Division ${d}` })),
});
const COMPETITIONS: PublicCompetition[] = [
  {
    id: 'c1',
    name: 'Cup',
    sport: 'football',
    seasons: [season('new', true, ['d1', 'd2']), season('old', false, ['d0'])],
  },
];
const standings = (id: string): PublicStandings => ({
  division: {
    id,
    name: `Division ${id}`,
    seasonName: 'new',
    competitionName: 'Cup',
    sport: 'football',
  },
  columns: [],
  tables: { overall: [], home: [], away: [] },
  computedAt: null,
  includesProvisional: false,
  teams: [],
  adjustments: [],
});

/** What the API answers, by path below the site; a number is a failure's status. */
let answers: Record<string, unknown>;
let asked: string[];
const UPCOMING = '/fixtures?view=upcoming&limit=100';
const page = (items: PublicFixture[], nextCursor: string | null = null) => ({ items, nextCursor });

beforeEach(() => {
  vi.stubEnv('API_URL', 'http://api.test');
  vi.stubEnv('WEB_ORIGIN', 'https://app.example.com');
  vi.stubEnv('SITE_DOMAIN', 'example.com');
  clearSharedCaches();
  asked = [];
  answers = {
    '': SITE,
    '/competitions': COMPETITIONS,
    '/teams': [team('h', 'Dynamos'), team('a', 'Highlanders')],
    '/divisions/d1/standings': standings('d1'),
    '/divisions/d0/standings': standings('d0'),
  };
  vi.stubGlobal('fetch', (input: string) => {
    const path = input.replace('http://api.test/v1/public/sites/harare', '');
    asked.push(path);
    const known = Object.entries(answers).find(([key]) => sameRequest(key, path))?.[1] ?? 404;
    return Promise.resolve(
      typeof known === 'number'
        ? new Response('{}', { status: known })
        : new Response(JSON.stringify(known)),
    );
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The order of query parameters means nothing. */
function sameRequest(a: string, b: string): boolean {
  const parts = (path: string) => {
    const [name, query = ''] = path.split('?');
    return `${name}?${query.split('&').sort().join('&')}`;
  };
  return parts(a) === parts(b);
}

describe('embedSnippet', () => {
  const siteUrl = 'https://harare.example.com';

  it('is an iframe and the script that resizes it', () => {
    expect(embedSnippet({ siteUrl, widget: 'table', division: 'd1', title: 'Table' })).toBe(
      '<iframe data-sportsscore src="https://harare.example.com/embed/table?division=d1" title="Table" width="100%" height="400" style="border:0" loading="lazy"></iframe>\n' +
        '<script async src="https://harare.example.com/embed.js"></script>',
    );
  });

  it('escapes " and < in the title', () => {
    const code = embedSnippet({ siteUrl, widget: 'table', title: `"><script>'&` });
    expect(code).toContain('title="&quot;&gt;&lt;script&gt;&#39;&amp;"');
  });

  it('encodes ids, and escapes the address they make', () => {
    const code = embedSnippet({
      siteUrl,
      widget: 'fixtures',
      division: 'a&b="<',
      team: 'x y#',
      title: 'Fixtures',
    });
    expect(code).toContain(
      'src="https://harare.example.com/embed/fixtures?division=a%26b%3D%22%3C&amp;team=x+y%23"',
    );
  });

  it('knows only the widgets there are', () => {
    for (const widget of ['nope', '', '../table', 'constructor']) {
      expect(() => embedSnippet({ siteUrl, widget: widget as Widget, title: 'x' })).toThrow(
        TypeError,
      );
    }
  });
});

describe('loadWidget', () => {
  it('shows the first current division when a table names none', async () => {
    expect(await loadWidget('harare', 'table', {})).toMatchObject({
      standings: { division: { id: 'd1' } },
    });
    answers['/competitions'] = [];
    clearSharedCaches();
    expect(await loadWidget('harare', 'table', {})).toMatchObject({ standings: null });
  });

  it('shows the table of an older season when it is asked for', async () => {
    expect(await loadWidget('harare', 'table', { division: 'd0' })).toMatchObject({
      standings: { division: { id: 'd0' } },
    });
  });

  it('applies a division and a team together', async () => {
    const found = [fixture()];
    answers['/fixtures?view=results&divisionId=d1&teamId=h&limit=10'] = page(found);
    expect(await loadWidget('harare', 'results', { division: 'd1', team: 'h' })).toMatchObject({
      fixtures: found,
    });
  });

  it.each([
    ['nope', {}],
    ['constructor', {}],
    ['Table', {}],
    ['table', { division: 'foreign' }],
    ['table', { division: '' }],
    ['table', { division: ['d1', 'd1'] }],
    ['table', { team: 'h' }],
    ['table', { division: 'd1', team: 'h' }],
    ['fixtures', { division: 'foreign' }],
    ['fixtures', { team: 'foreign' }],
    ['fixtures', { team: '' }],
    ['results', { division: 'd1', team: 'foreign' }],
    ['countdown', { team: ['h', 'a'] }],
    ['scoreboard', { division: 'foreign', team: 'h' }],
  ])('has nothing for %s %j', async (widget, target) => {
    answers[UPCOMING] = page([]);
    expect(await loadWidget('harare', widget, target)).toBeNull();
    expect(asked.filter((path) => path.startsWith('/fixtures'))).toEqual([]);
  });

  it('has nothing when the site is not public, and throws when the API fails', async () => {
    answers[''] = 404;
    for (const widget of WIDGETS) expect(await loadWidget('harare', widget, {})).toBeNull();
    answers[''] = SITE;
    answers['/competitions'] = 500;
    clearSharedCaches();
    await expect(loadWidget('harare', 'table', {})).rejects.toThrow();
  });

  it('counts down to the next match that is still going ahead', async () => {
    const list = [
      fixture({ id: 'kicked-off', kickoffAt: at(-1) }),
      fixture({ id: 'live', kickoffAt: at(-1), status: 'LIVE' }),
      fixture({ id: 'postponed', kickoffAt: at(1), status: 'POSTPONED' }),
      fixture({ id: 'cancelled', kickoffAt: at(2), status: 'CANCELLED' }),
      fixture({ id: 'abandoned', kickoffAt: at(3), status: 'ABANDONED' }),
    ];
    const next = fixture({ id: 'next', kickoffAt: at(4) });
    answers[UPCOMING] = page(list, 'more');
    answers[`${UPCOMING}&cursor=more`] = page([next, fixture({ id: 'later', kickoffAt: at(5) })]);
    expect(await loadWidget('harare', 'countdown', {})).toMatchObject({ next: { id: 'next' } });
    answers[UPCOMING] = page(list);
    clearSharedCaches();
    expect(await loadWidget('harare', 'countdown', {})).toMatchObject({ next: null });
  });

  it('stops looking for a next match after a few pages', async () => {
    const off = page([fixture({ kickoffAt: at(1), status: 'POSTPONED' })], 'again');
    answers[UPCOMING] = off;
    answers[`${UPCOMING}&cursor=again`] = off;
    expect(await loadWidget('harare', 'countdown', {})).toMatchObject({ next: null });
    expect(asked.length).toBeLessThan(10);
  });

  it('scores live matches, else the latest result, else nothing', async () => {
    const live = [1, 2].map((n) =>
      fixture({ id: `live${n}`, status: 'LIVE', kickoffAt: at(-n / 2) }),
    );
    const latest = '/fixtures?view=results&limit=1';
    const done = fixture({ id: 'done', status: 'COMPLETED' });
    answers[UPCOMING] = page([
      fixture({ id: 'waiting', kickoffAt: at(-1) }),
      ...live,
      fixture({ id: 'next', kickoffAt: at(1) }),
    ]);
    answers[latest] = page([done]);
    const load = async () => {
      clearSharedCaches();
      return loadWidget('harare', 'scoreboard', {});
    };
    expect(await load()).toMatchObject({ live: true, fixtures: live });
    answers[UPCOMING] = page([]);
    expect(await load()).toMatchObject({ live: false, fixtures: [done] });
    answers[latest] = page([]);
    expect(await load()).toMatchObject({ live: false, fixtures: [] });
  });
});

describe('a widget page', () => {
  const show = async (widget: string, query = {}) =>
    renderToStaticMarkup(
      await EmbedPage({
        params: Promise.resolve({ slug: 'harare', widget }),
        searchParams: Promise.resolve(query),
      }),
    );

  it('says whether the scores are live or the latest', async () => {
    const score = { homeResult: { score: 2 }, awayResult: { score: 1 } };
    answers[UPCOMING] = page([fixture({ status: 'LIVE', kickoffAt: at(-1), ...score })]);
    answers['/fixtures?view=results&limit=1'] = page([fixture({ status: 'COMPLETED', ...score })]);
    expect(await show('scoreboard')).toContain(t('embed.live'));
    answers[UPCOMING] = page([]);
    clearSharedCaches();
    const latest = await show('scoreboard');
    expect(latest).toContain(t('embed.latestResult'));
    expect(latest).not.toContain(t('embed.live'));
  });

  it('opens every link on the full site, in a new tab', async () => {
    const matches = page([fixture({ kickoffAt: at(2) })]);
    answers[UPCOMING] = matches;
    answers['/fixtures?view=upcoming&limit=10'] = matches;
    answers['/fixtures?view=results&limit=10'] = matches;
    answers['/fixtures?view=results&limit=1'] = matches;
    for (const widget of WIDGETS) {
      const links = (await show(widget)).match(/<a [^>]*>/g) ?? [];
      expect(links.length, widget).toBeGreaterThan(0);
      for (const link of links) {
        expect(link).toContain('href="https://harare.example.com/');
        expect(link).toContain('target="_blank"');
        expect(link).toContain('rel="noopener"');
      }
    }
  });
});

describe('serveSite, for widgets', () => {
  const serve = (path: string, method = 'GET') =>
    serveSite(new NextRequest(`http://harare.example.com${path}`, { method }), 'harare');
  const seen = async (path: string) => {
    const res = await serve(path);
    const to = res.headers.get('x-middleware-rewrite');
    expect(res.headers.get('content-security-policy'), path).toBe('frame-ancestors *');
    expect(res.headers.get('x-robots-tag'), path).toBe('noindex');
    return [res.status, to && new URL(to).pathname + new URL(to).search];
  };

  it('passes a widget on once its data has been found', async () => {
    expect(await seen('/embed/table?division=d1')).toEqual([
      200,
      '/embed/harare/table?division=d1',
    ]);
    const before = asked.length;
    await loadWidget('harare', 'table', { division: 'd1' });
    // The page gets the remembered answers.
    expect(asked.length).toBe(before);
  });

  it('gives one 404 for whatever is not there', async () => {
    const bodies = new Set<string>();
    const missing = async (path: string) => {
      expect(await seen(path)).toEqual([404, null]);
      bodies.add(await (await serve(path)).text());
    };
    for (const path of [
      '/embed/nope',
      '/embed/table/x',
      '/embed/%74able',
      '/embed/table?division=foreign',
      '/embed/table?division=d1&division=d1',
      '/embed/fixtures?team=foreign',
    ]) {
      await missing(path);
    }
    answers[''] = 404;
    clearSharedCaches();
    await missing('/embed/table');
    expect(bodies.size).toBe(1);
    const [body] = bodies;
    expect(body).toContain(t('embed.unavailable'));
    expect(body).not.toMatch(/harare|<script/i);
  });

  it('is unavailable for now when the API fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answers['/competitions'] = 500;
    expect(await seen('/embed/table')).toEqual([503, null]);
    expect(log).toHaveBeenCalledOnce();
  });

  it('refuses everything but reading, with the same headers', async () => {
    const res = await serve('/embed/table', 'POST');
    expect(res.status).toBe(405);
    expect(res.headers.get('content-security-policy')).toBe('frame-ancestors *');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect((await serve('/', 'POST')).headers.get('x-robots-tag')).toBeNull();
    expect((await serve('/embed')).headers.get('content-security-policy')).toBe(
      "frame-ancestors 'none'",
    );
  });
});

describe('embed.js', () => {
  const script = readFileSync(new URL('../public/embed.js', import.meta.url), 'utf8');
  const ORIGIN = 'https://harare.example.com';
  type Listener = (event: { source: unknown; origin: string; data: unknown }) => void;

  /** Runs the script in a pretend page with these iframes. */
  function run(...srcs: string[]) {
    const frames = srcs.map((src) => ({
      src,
      style: { height: '' },
      contentWindow: { postMessage: vi.fn() },
    }));
    const listeners: Listener[] = [];
    const window: Record<string, unknown> = {
      addEventListener: (_type: string, listener: Listener) => listeners.push(listener),
    };
    const document = {
      querySelectorAll: () => frames,
      createElement: () => ({
        set href(value: string) {
          const { protocol, host } = new URL(value);
          Object.assign(this, { protocol, host });
        },
      }),
    };
    const start = () =>
      (new Function('window', 'document', script) as (w: object, d: object) => void)(
        window,
        document,
      );
    start();
    return {
      frames,
      window,
      start,
      send: (frame: number, data: unknown, origin = ORIGIN) =>
        listeners.forEach((l) => l({ source: frames[frame]?.contentWindow, origin, data })),
      heights: () => frames.map((f) => f.style.height),
    };
  }
  const height = (value: unknown) => ({ type: 'sportsscore:height', height: value });

  it('resizes the iframe that sent the message, and no other', () => {
    const host = run(`${ORIGIN}/embed/table`, `${ORIGIN}/embed/fixtures`);
    host.send(1, height(612.2));
    expect(host.heights()).toEqual(['', '613px']);
    host.start();
    host.send(0, height(99));
    expect(host.heights()).toEqual(['99px', '613px']);
    expect(Object.keys(host.window)).toEqual(['addEventListener']);
  });

  it('keeps the height within bounds', () => {
    const host = run(`${ORIGIN}/embed/table`);
    for (const [sent, set] of [
      [1, '50px'],
      [-5, '50px'],
      [1e9, '5000px'],
    ] as const) {
      host.send(0, height(sent));
      expect(host.heights()).toEqual([set]);
    }
  });

  it('ignores messages that are not a widget’s', () => {
    const host = run(`${ORIGIN}/embed/table`);
    for (const data of [
      undefined,
      null,
      'sportsscore:height',
      7,
      {},
      { height: 300 },
      { type: 'other', height: 300 },
      height(undefined),
      height(NaN),
      height(Infinity),
      height('300'),
      height({ valueOf: () => 300 }),
    ]) {
      host.send(0, data);
    }
    host.send(0, height(300), 'https://evil.example.com');
    host.send(5, height(300));
    expect(host.heights()).toEqual(['']);
  });

  it('asks widgets that are already there for their height', () => {
    const host = run(`${ORIGIN}/embed/table`);
    expect(host.frames[0]!.contentWindow.postMessage).toHaveBeenCalledWith(
      { type: 'sportsscore:measure' },
      '*',
    );
  });
});
