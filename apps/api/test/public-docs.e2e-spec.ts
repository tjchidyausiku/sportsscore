import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { listRoutes } from './helpers';

/**
 * docs/public-api.md against the router. The document writes a route as
 * `GET /v1/public/...`, with the parameter names of the code; in any other path
 * a parameter may also be a real value.
 */
const DOCUMENT = resolve(__dirname, '../../../docs/public-api.md');
const PREFIX = '/v1/public';
/** Outside the prefix. The other routes for devices are the app's own. */
const REGISTER = 'POST /v1/devices';

describe('docs/public-api.md', () => {
  let app: INestApplication;
  let routes: string[];
  let text: string;

  beforeAll(async () => {
    app = await createApp(loadConfig());
    routes = listRoutes(app)
      .map((r) => `${r.method} ${r.path}`)
      .filter((route) => route === REGISTER || / \/v1\/public(\/|$)/.test(route));
    text = readFileSync(DOCUMENT, 'utf8');
  });
  afterAll(() => app.close());

  /** The routes it declares: `GET /path`, without a query. */
  const declared = () =>
    [...text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) (\/[A-Za-z0-9_:./-]*)/g)].map(
      (m) => `${m[1]} ${m[2]!.replace(/\.+$/, '')}`,
    );

  /** Every path of these, wherever it stands. */
  const mentioned = () =>
    [...text.matchAll(/\/v1\/(?:public|devices)(?:\/[A-Za-z0-9_:.-]+)*/g)]
      .map((m) => m[0].replace(/\.+$/, ''))
      .filter((path) => path !== PREFIX);

  /** A `:name` must be the route's own; anything else may stand where it has one. */
  const fits = (path: string, route: string) => {
    const [got, want] = [path.split('/'), route.split(' ')[1]!.split('/')];
    return (
      got.length === want.length &&
      want.every((part, i) => part === got[i] || (part.startsWith(':') && !got[i]!.startsWith(':')))
    );
  };

  it('declares every public route', () => {
    expect(routes).toContain(REGISTER);
    expect(routes.length).toBeGreaterThan(1);
    const inDocument = new Set(declared());
    expect(routes.filter((route) => !inDocument.has(route))).toEqual([]);
  });

  it('says what a result that nobody has confirmed looks like, and what an old answer lacks', () => {
    expect(text).toContain('"verification": "confirmed"');
    for (const value of ['`"provisional"`', '`"confirmed"`', '`null`']) {
      expect(text).toMatch(new RegExp(`^\\| ${value} +\\|`, 'm'));
    }
    expect(text).toMatch(/Treat a missing or unknown\s+one as `null`/);
    expect(text).toContain('"includesProvisional": false');
  });

  it('names no route that does not exist', () => {
    expect(declared().length).toBeGreaterThan(0);
    expect(mentioned().length).toBeGreaterThan(0);
    expect(declared().filter((route) => !routes.includes(route))).toEqual([]);
    expect(mentioned().filter((path) => !routes.some((route) => fits(path, route)))).toEqual([]);
  });
});
