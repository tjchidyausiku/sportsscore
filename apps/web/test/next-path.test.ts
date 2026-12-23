import { describe, expect, it } from 'vitest';
import { loginUrl, nextOrDashboard, safeNextPath } from '../lib/next-path';

const TOKEN = 'r0l6GiNQF6qHmOXRPkaDmxzRNtwLbLmnUMyPSBqe7sI';

describe('safeNextPath', () => {
  it('accepts same-origin paths under a supported locale', () => {
    for (const p of [
      `/en/invite/${TOKEN}`,
      '/sn/dashboard',
      '/nd/orgs/new',
      '/en/orgs/new?x=1',
      '/en/dashboard#top',
    ]) {
      expect(safeNextPath(p)).toBe(p);
    }
  });

  it('rejects anything that could leave the site or is not a locale path', () => {
    for (const p of [
      undefined,
      null,
      42,
      ['/en/dashboard'],
      '',
      '/',
      '/en',
      'en/dashboard',
      '/fr/dashboard',
      '/EN/dashboard',
      '/dashboard',
      '//evil.example',
      '//evil.example/en/x',
      '/en//evil.example',
      '/\\evil.example',
      '/en/\\evil.example',
      '\\\\evil.example',
      'https://evil.example/en/dashboard',
      'http:/en/dashboard',
      'javascript:alert(1)',
      ' /en/dashboard',
      '/en/dash\nboard',
      '/en/dash\tboard',
      '/en/../../evil',
      '/en/./dashboard',
      '/en/%2e%2e/x',
      '/api/session/logout',
    ]) {
      expect(safeNextPath(p), JSON.stringify(p)).toBeNull();
    }
  });
});

describe('nextOrDashboard', () => {
  it('falls back to the dashboard', () => {
    expect(nextOrDashboard('//evil.example', 'sn')).toBe('/sn/dashboard');
    expect(nextOrDashboard(undefined, 'en')).toBe('/en/dashboard');
    expect(nextOrDashboard('/en/orgs/new', 'en')).toBe('/en/orgs/new');
  });
});

describe('loginUrl', () => {
  it('carries a safe next, encoded', () => {
    expect(loginUrl('en', `/en/invite/${TOKEN}`)).toBe(`/en/login?next=%2Fen%2Finvite%2F${TOKEN}`);
    expect(loginUrl('en', `/en/invite/${TOKEN}`, 'register')).toBe(
      `/en/register?next=%2Fen%2Finvite%2F${TOKEN}`,
    );
  });
  it('drops an unsafe or missing next', () => {
    expect(loginUrl('en', '//evil.example')).toBe('/en/login');
    expect(loginUrl('nd', null)).toBe('/nd/login');
  });
});
