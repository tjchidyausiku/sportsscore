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

describe('docs/public-api.md', () => {
  let app: INestApplication;
  let routes: string[];
  let text: string;

  beforeAll(async () => {
    app = await createApp(loadConfig());
    routes = listRoutes(app)
      .filter((r) => r.path === PREFIX || r.path.startsWith(`${PREFIX}/`))
      .map((r) => `${r.method} ${r.path}`);
    text = readFileSync(DOCUMENT, 'utf8');
  });
  afterAll(() => app.close());

  /** The routes it declares: `GET /path`, without a query. */
  const declared = () =>
    [...text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) (\/[A-Za-z0-9_:./-]*)/g)].map(
      (m) => `${m[1]} ${m[2]!.replace(/\.+$/, '')}`,
    );

  /** Every path under the prefix, wherever it stands. */
  const mentioned = () =>
    [...text.matchAll(/\/v1\/public(?:\/[A-Za-z0-9_:.-]+)*/g)]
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
    expect(routes.length).toBeGreaterThan(0);
    const inDocument = new Set(declared());
    expect(routes.filter((route) => !inDocument.has(route))).toEqual([]);
  });

  it('names no route that does not exist', () => {
    expect(declared().length).toBeGreaterThan(0);
    expect(mentioned().length).toBeGreaterThan(0);
    expect(declared().filter((route) => !routes.includes(route))).toEqual([]);
    expect(mentioned().filter((path) => !routes.some((route) => fits(path, route)))).toEqual([]);
  });
});
