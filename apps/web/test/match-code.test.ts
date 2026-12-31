import QRCode from 'qrcode';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { joinLink, joinQr } from '../lib/match-code';

afterEach(() => vi.unstubAllEnvs());

describe('joinLink', () => {
  it('keeps the code behind the #, which no server is sent', () => {
    vi.stubEnv('WEB_ORIGIN', 'https://league.example.com/');
    const link = joinLink('ABCD2345');
    expect(link).toBe('https://league.example.com/join#ABCD2345');
    expect(new URL(link).pathname + new URL(link).search).toBe('/join');
  });
});

describe('joinQr', () => {
  it('draws the squares of the link, with the margin that readers need', () => {
    vi.stubEnv('WEB_ORIGIN', 'https://league.example.com');
    const { size, path } = joinQr('ABCD2345');
    const { modules } = QRCode.create('https://league.example.com/join#ABCD2345', {
      errorCorrectionLevel: 'M',
    });
    expect(size).toBe(modules.size + 8);
    const drawn = new Set<string>();
    for (const [, x, y, width] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
      for (let i = 0; i < Number(width); i++) drawn.add(`${Number(x) + i} ${y}`);
    }
    const dark = new Set<string>();
    for (let y = 0; y < modules.size; y++) {
      for (let x = 0; x < modules.size; x++) {
        if (modules.get(y, x)) dark.add(`${x + 4} ${y + 4}`);
      }
    }
    expect(drawn).toEqual(dark);
  });
});
