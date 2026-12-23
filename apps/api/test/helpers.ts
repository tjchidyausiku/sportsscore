import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createSportRegistry, type SportDefinition } from '@ss/sport-engine';
import { SPORTS } from '@ss/sports';
import request from 'supertest';
import { configureApp } from '../src/app';
import { AppModule } from '../src/app.module';
import type { AppConfig } from '../src/config';
import { SPORT_REGISTRY } from '../src/sports/sport-registry.provider';

/** Shared e2e helpers: boot is done by each spec via createApp(loadConfig()). */

export const PASSWORD = 'correct-horse-battery';

let seq = 0;

/** A unique, lowercase email for this run. */
export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}${Date.now()}-${++seq}@example.com`;
}

/** A unique valid org slug for this run. */
export function uniqueSlug(prefix = 'org'): string {
  return `${prefix}-${Date.now().toString(36)}-${++seq}`;
}

export interface RegisteredUser {
  user: { id: string; email: string; displayName: string; locale: string };
  accessToken: string;
  refreshToken: string;
}

export async function registerUser(
  app: INestApplication,
  email: string = uniqueEmail(),
  displayName = 'Test User',
): Promise<RegisteredUser> {
  const res = await request(app.getHttpServer())
    .post('/v1/auth/register')
    .send({ email, password: PASSWORD, displayName })
    .expect(201);
  return res.body as RegisteredUser;
}

export const bearer = (token: string): [string, string] => ['Authorization', `Bearer ${token}`];

// --- Mailpit (local SMTP sink) -------------------------------------------

const MAILPIT_API = process.env.MAILPIT_API_URL ?? 'http://localhost:8025/api/v1';

interface MailpitSummary {
  ID: string;
  To: { Address: string }[];
}

export async function clearMailpit(): Promise<void> {
  const res = await fetch(`${MAILPIT_API}/messages`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Mailpit clear failed: ${res.status}`);
}

/** Text bodies of every message sent to `to`, newest first. Polls briefly. */
export async function mailsTo(to: string, timeoutMs = 3000): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const list = (await (await fetch(`${MAILPIT_API}/messages?limit=200`)).json()) as {
      messages: MailpitSummary[];
    };
    const ids = list.messages
      .filter((m) => m.To.some((t) => t.Address.toLowerCase() === to.toLowerCase()))
      .map((m) => m.ID);
    if (ids.length > 0 || Date.now() > deadline) {
      return Promise.all(
        ids.map(async (id) => {
          const msg = (await (await fetch(`${MAILPIT_API}/message/${id}`)).json()) as {
            Text: string;
            HTML: string;
          };
          return `${msg.Text}\n${msg.HTML}`;
        }),
      );
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Extract the invitation token from the newest invite email sent to `to`. */
export async function inviteTokenFor(to: string, webOrigin: string): Promise<string> {
  const [body] = await mailsTo(to);
  if (!body) throw new Error(`no email to ${to}`);
  const prefix = `${webOrigin.replace(/\/+$/, '')}/invite/`;
  const at = body.indexOf(prefix);
  if (at < 0) throw new Error(`no invite link in email to ${to}`);
  const match = /^[A-Za-z0-9_-]+/.exec(body.slice(at + prefix.length));
  if (!match) throw new Error('malformed invite link');
  return match[0];
}

// --- App with extra sports ------------------------------------------------

/**
 * The app with its sport registry replaced (Nest's `overrideProvider`), so a test
 * can prove a new sport needs only a definition: no migration, no API change.
 */
export async function createAppWithSports(
  config: AppConfig,
  extra: SportDefinition[],
): Promise<INestApplication> {
  const registry = createSportRegistry([...SPORTS.list(), ...extra]);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(SPORT_REGISTRY)
    .useValue(registry)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error', 'warn'] });
  configureApp(app, config);
  await app.init();
  return app;
}

// --- Router ---------------------------------------------------------------

export interface AppRoute {
  /** Upper case, e.g. `GET`; `_ALL` for a handler of every method. */
  method: string;
  /** As registered, e.g. `/v1/public/sites/:slug`. */
  path: string;
}

/**
 * Every route the app really serves, read from Express's router. Throws rather
 * than return a list that could be incomplete, so a check over it cannot pass
 * by looking at nothing.
 */
export function listRoutes(app: INestApplication): AppRoute[] {
  const express = app.getHttpAdapter().getInstance() as {
    _router?: {
      stack: { name: string; route?: { path: unknown; methods: Record<string, boolean> } }[];
    };
  };
  const stack = express._router?.stack ?? [];
  if (stack.some((layer) => layer.name === 'router')) {
    throw new Error('listRoutes: nested routers are not supported');
  }
  const routes = stack.flatMap(({ route }) => {
    if (!route) return [];
    const paths: unknown[] = Array.isArray(route.path) ? route.path : [route.path];
    return paths.flatMap((path) => {
      if (typeof path !== 'string') throw new Error('listRoutes: a route path is not a string');
      return Object.keys(route.methods).map((method) => ({ method: method.toUpperCase(), path }));
    });
  });
  if (routes.length === 0) throw new Error('listRoutes: found no routes');
  return routes;
}
