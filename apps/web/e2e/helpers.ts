import http, { type IncomingHttpHeaders } from 'node:http';
import { expect, type Page } from '@playwright/test';
import { createApiClient, type ApiClient, type Org, type Role } from '@ss/sdk';
import { API_URL, WEB_URL } from './servers.cjs';

export const PASSWORD = 'correct-horse-battery';
/** Unique per run, so repeated runs against the same dev DB never collide. */
export const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
let n = 0;

export const uniqueEmail = (prefix: string, tag: string) =>
  `e2e-${prefix}-${tag}-${run}-${++n}@example.com`;

export function client(token: string | null = null): ApiClient {
  return createApiClient({ baseUrl: API_URL, getAccessToken: () => token });
}

export interface TestUser {
  email: string;
  api: ApiClient;
}

export async function registerViaApi(prefix: string, tag: string): Promise<TestUser> {
  const email = uniqueEmail(prefix, tag);
  const result = await client().auth.register({ displayName: tag, email, password: PASSWORD });
  return { email, api: client(result.accessToken) };
}

/** An owner with a ZW league, created through the API. */
export async function leagueWithOwner(
  prefix: string,
  tag: string,
): Promise<{ owner: TestUser; org: Org }> {
  const owner = await registerViaApi(prefix, `${tag}-owner`);
  const org = await owner.api.orgs.create({
    type: 'LEAGUE',
    name: `${prefix.toUpperCase()} ${tag} ${run}`,
    slug: `${prefix}-${tag}-${run}-${++n}`,
    countryCode: 'ZW',
  });
  return { owner, org };
}

export async function login(page: Page, email: string) {
  await page.goto('/en/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/en\/dashboard$/);
}

/** See playwright.config.ts. Mailpit catches the API's SMTP mail locally. */
export const MAILPIT = 'http://localhost:8025';

interface MailpitList {
  messages: { ID: string; To: { Address: string }[] }[];
}

/** Sends an invitation and returns the path of the link in the email. */
export async function inviteAndReadLink(
  api: ApiClient,
  orgId: string,
  email: string,
  role: Role,
): Promise<string> {
  await api.orgs.invite(orgId, { email, role });
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await fetch(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
        );
        const list = (await res.json()) as MailpitList;
        id = list.messages.find((m) => m.To.some((to) => to.Address === email))?.ID;
        return id;
      },
      { timeout: 10_000 },
    )
    .toBeTruthy();
  const message = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
    Text: string;
  };
  const link = /https?:\/\/\S+\/invite\/[A-Za-z0-9_-]{43}/.exec(message.Text)?.[0];
  expect(link, 'invitation link in the email').toBeTruthy();
  // The email links to /invite/<token> on WEB_ORIGIN; the middleware adds the locale.
  const path = new URL(link!).pathname;
  expect(path).toMatch(/^\/invite\/[A-Za-z0-9_-]{43}$/);
  return path;
}

/** SITE_DOMAIN is the e2e web server's own host (see servers.cjs). */
export const siteHost = (slug: string) => `${slug}.${new URL(WEB_URL).host}`;
export const siteAddress = (slug: string, path = '/') => `http://${siteHost(slug)}${path}`;

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * One request to the web server with the given `Host`: Node does not resolve
 * `*.localhost` everywhere, as browsers do. The path is sent exactly as written
 * and redirects are not followed.
 */
export function rawRequest(
  host: string,
  path: string,
  { method = 'GET', headers = {}, body = '', port = new URL(WEB_URL).port } = {} as {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    port?: string;
  },
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: { ...headers, host }, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.setHeader('content-length', Buffer.byteLength(body));
    req.end(body);
  });
}
