import { isLocale } from '@ss/i18n';

/**
 * Validation for the `?next=` return path used after login/register (e.g.
 * back to an invitation). Only same-origin, relative paths under a supported
 * locale are allowed, so `next` can never become an open redirect.
 * Safe to import from client and server code.
 */

const MAX_LENGTH = 512;
const PROBE_ORIGIN = 'http://next-path.invalid';

/** Returns `value` when it is a safe in-app path like `/en/invite/abc`, else null. */
export function safeNextPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LENGTH) return null;
  // Leading slash, no protocol-relative `//`, no backslashes (browsers treat
  // `\` as `/`), no whitespace or control characters.
  if (!value.startsWith('/') || value.includes('//') || value.includes('\\')) return null;
  if (/\s/.test(value) || [...value].some((c) => c.charCodeAt(0) < 0x20 || c === '\u007f')) {
    return null;
  }

  const path = value.split(/[?#]/, 1)[0] ?? '';
  // Percent-escapes in the path could hide `.`, `/` or `\` (e.g. `%2e%2e`).
  if (path.includes('%')) return null;
  const segments = path.split('/').slice(1);
  if (segments.some((s) => s === '.' || s === '..')) return null;
  const [locale, section] = segments;
  if (!locale || !isLocale(locale) || !section) return null;

  // Belt and braces: resolving it must stay on our origin and not change it.
  let url: URL;
  try {
    url = new URL(value, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN || url.pathname + url.search + url.hash !== value) return null;
  return value;
}

/** Where to go after signing in: a safe `next`, otherwise the dashboard. */
export function nextOrDashboard(next: unknown, locale: string): string {
  return safeNextPath(next) ?? `/${locale}/dashboard`;
}

/** Login (or register) URL that returns to `next` afterwards, when `next` is safe. */
export function loginUrl(
  locale: string,
  next: unknown,
  page: 'login' | 'register' = 'login',
): string {
  const safe = safeNextPath(next);
  return safe ? `/${locale}/${page}?next=${encodeURIComponent(safe)}` : `/${locale}/${page}`;
}
