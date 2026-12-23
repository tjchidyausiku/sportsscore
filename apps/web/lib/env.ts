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
  const domain = process.env.SITE_DOMAIN || 'localhost:3000';
  return `${new URL(webOrigin()).protocol}//${slug}.${domain}${path}`;
}

/** Cookies get `Secure` everywhere except plain-HTTP local development. */
export function isLocalOrigin(): boolean {
  const { hostname } = new URL(webOrigin());
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}
