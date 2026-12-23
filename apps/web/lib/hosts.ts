import { normaliseSlug, validateSlug } from '@ss/core';

export type HostTarget = { kind: 'app' } | { kind: 'site'; slug: string } | { kind: 'none' };

/** Lower case, without a port or the trailing dot of a full domain name. */
function hostname(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/:[^:\]]*$/, '')
    .replace(/\.$/, '');
}

/**
 * Who a request's `Host` header is for. `site`: an organisation's public website,
 * one label below `siteDomain`; whether it exists is for the API to say. `none`:
 * any other name below `siteDomain`. `app`: the workspace, on every other host.
 * Never throws, whatever the client sent. Ports are ignored.
 */
export function parseHost(
  host: string | null,
  cfg: { webHost: string; siteDomain: string },
): HostTarget {
  const name = hostname(host ?? '');
  if (name === hostname(cfg.webHost)) return { kind: 'app' };
  const suffix = `.${hostname(cfg.siteDomain)}`;
  if (!name.endsWith(suffix)) return { kind: 'app' };
  const slug = normaliseSlug(name.slice(0, -suffix.length));
  return validateSlug(slug) === 'ok' ? { kind: 'site', slug } : { kind: 'none' };
}
