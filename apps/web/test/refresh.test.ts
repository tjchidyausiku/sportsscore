import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REMEMBER_MS, refreshSession, resetRefreshMemo, revokeRefreshToken } from '../lib/refresh';

let n = 0;
const fetchMock = vi.fn(async (_url: string, init: { body?: string }) => {
  const { refreshToken } = JSON.parse(init.body ?? '{}') as { refreshToken: string };
  if (refreshToken === 'DEAD') {
    return { status: 401, ok: false, text: async () => '{"message":"auth.invalidRefreshToken"}' };
  }
  if (refreshToken === 'DOWN') return { status: 503, ok: false, text: async () => '' };
  n += 1;
  const body = JSON.stringify({ accessToken: `AT${n}`, refreshToken: `RT${n}` });
  return { status: 200, ok: true, text: async () => body };
});

beforeEach(() => {
  process.env.API_URL = 'http://api.test';
  n = 0;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.useFakeTimers();
  resetRefreshMemo();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('refreshSession', () => {
  it('is single-flight: concurrent calls with the same token make one API call', async () => {
    const [a, b] = await Promise.all([refreshSession('RT0'), refreshSession('RT0')]);
    expect(a).toEqual({ accessToken: 'AT1', refreshToken: 'RT1' });
    expect(b).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('remembers a rotation for 5 seconds only', async () => {
    expect(REMEMBER_MS).toBe(5_000);
    await refreshSession('RT0');
    vi.advanceTimersByTime(REMEMBER_MS - 1);
    await expect(refreshSession('RT0')).resolves.toMatchObject({ refreshToken: 'RT1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    // Expired: the old token goes to the API again (which would see reuse).
    await expect(refreshSession('RT0')).resolves.toMatchObject({ refreshToken: 'RT2' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops serving a remembered rotation once logout revokes the new token', async () => {
    const pair = await refreshSession('RT0');
    revokeRefreshToken(pair!.refreshToken);
    await expect(refreshSession('RT0')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('revoking the old token also works, including while the refresh is in flight', async () => {
    const pending = refreshSession('RT0');
    revokeRefreshToken('RT0');
    await expect(pending).resolves.toBeNull();
    await expect(refreshSession('RT0')).resolves.toBeNull();
  });

  it('resolves null for a rejected token and rejects (uncached) when the API is down', async () => {
    await expect(refreshSession('DEAD')).resolves.toBeNull();
    await expect(refreshSession('DOWN')).rejects.toMatchObject({ status: 503 });
    await expect(refreshSession('DOWN')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
