import { afterEach, describe, expect, it, vi } from 'vitest';
import { siteUrl } from '../lib/env';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('siteUrl', () => {
  it('is the slug as a subdomain of SITE_DOMAIN, with the scheme of WEB_ORIGIN', () => {
    vi.stubEnv('WEB_ORIGIN', 'https://app.example.com');
    vi.stubEnv('SITE_DOMAIN', 'example.com');
    expect(siteUrl('harare-league')).toBe('https://harare-league.example.com/');
    expect(siteUrl('harare-league', '/news')).toBe('https://harare-league.example.com/news');
  });

  it('defaults to localhost:3000', () => {
    vi.stubEnv('WEB_ORIGIN', 'http://localhost:3000');
    vi.stubEnv('SITE_DOMAIN', '');
    expect(siteUrl('harare-league')).toBe('http://harare-league.localhost:3000/');
  });
});
