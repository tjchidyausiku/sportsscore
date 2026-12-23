import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { register } from '../instrumentation';

const EXAMPLE = 'dev-internal-api-token-change-me-00000';
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

beforeEach(() => {
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  vi.stubEnv('NEXT_PHASE', '');
  vi.stubEnv('WEB_ORIGIN', 'https://sports.example.com');
  vi.stubEnv('SITE_DOMAIN', 'sports.example.com');
  vi.stubEnv('INTERNAL_API_TOKEN', 'x'.repeat(32));
  for (const spy of [warn, error, exit]) spy.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe('at the start of a deployed web server', () => {
  it('says nothing when all is set', async () => {
    await register();
    expect(warn).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it('refuses to start without SITE_DOMAIN or with the example token', async () => {
    vi.stubEnv('SITE_DOMAIN', '');
    await register();
    expect(exit).toHaveBeenLastCalledWith(1);
    expect(error.mock.lastCall?.[0]).toMatch(/SITE_DOMAIN/);
    vi.stubEnv('SITE_DOMAIN', 'sports.example.com');
    vi.stubEnv('INTERNAL_API_TOKEN', EXAMPLE);
    await register();
    expect(exit).toHaveBeenCalledTimes(2);
    expect(error.mock.lastCall?.[0]).toMatch(/INTERNAL_API_TOKEN/);
  });

  it('warns once of a missing token', async () => {
    vi.stubEnv('INTERNAL_API_TOKEN', '');
    await register();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/INTERNAL_API_TOKEN/);
  });

  it.each([
    ['WEB_ORIGIN', 'http://localhost:3000'],
    // `next build` needs none of it.
    ['NEXT_PHASE', 'phase-production-build'],
  ])('asks nothing when %s is %s', async (name, value) => {
    vi.stubEnv(name, value);
    vi.stubEnv('SITE_DOMAIN', '');
    for (const token of ['', EXAMPLE]) {
      vi.stubEnv('INTERNAL_API_TOKEN', token);
      await register();
    }
    expect(warn).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
});
