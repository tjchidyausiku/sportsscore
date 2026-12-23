import { EXAMPLE_INTERNAL_API_TOKEN, isLocalUrl } from '@ss/core';
import 'server-only';

/** Server-side configuration. Values come from the root `.env` (see package scripts). */

function required(name: 'API_URL' | 'WEB_ORIGIN'): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

export function apiUrl(): string {
  return required('API_URL');
}

/**
 * Exempts this server's public API calls from the rate limit: it asks on behalf
 * of every visitor. Only for requests to the API; never send it to a browser.
 */
export function internalApiHeaders(): Record<string, string> {
  const token = process.env.INTERNAL_API_TOKEN;
  return token ? { 'x-internal-token': token } : {};
}

export function webOrigin(): string {
  return new URL(required('WEB_ORIGIN')).origin;
}

/**
 * The address of an organisation's public website: its slug as a subdomain of
 * SITE_DOMAIN, with the scheme of WEB_ORIGIN. Nothing is checked or encoded:
 * pass a slug that `validateSlug` accepts and a path that starts with `/`.
 */
export function siteUrl(slug: string, path = '/'): string {
  return `${new URL(webOrigin()).protocol}//${slug}.${siteDomain()}${path}`;
}

/** The domain below which every public website has its own name. May include a port. */
export function siteDomain(): string {
  return process.env.SITE_DOMAIN || 'localhost:3000';
}

/** How long an answer of the public API may be reused; the API sends the same limit. */
export function publicCacheSeconds(): number {
  const seconds = Number(process.env.PUBLIC_CACHE_SECONDS || 30);
  if (!Number.isInteger(seconds) || seconds < 0) {
    throw new Error('PUBLIC_CACHE_SECONDS must be a whole number, 0 or more');
  }
  return seconds;
}

/** Cookies get `Secure` everywhere except plain-HTTP local development. */
export function isLocalOrigin(): boolean {
  return isLocalUrl(webOrigin());
}

/**
 * Refuses defaults that are only right on this machine: without SITE_DOMAIN no public
 * website has an address, and anyone can read the example token.
 */
export function checkSettings(): void {
  if (isLocalOrigin()) return;
  const token = process.env.INTERNAL_API_TOKEN;
  if (!process.env.SITE_DOMAIN) {
    throw new Error(
      'SITE_DOMAIN must be set to the domain below which the public websites are served',
    );
  }
  if (token === EXAMPLE_INTERNAL_API_TOKEN) {
    throw new Error(
      'INTERNAL_API_TOKEN: the value in .env.example is public; set a random one of your own',
    );
  }
  if (!token) {
    console.warn(
      'WARNING: INTERNAL_API_TOKEN is not set. All visitors of the public websites share one rate limit and will see errors. Set the same random value for the API and the web server.',
    );
  }
}
