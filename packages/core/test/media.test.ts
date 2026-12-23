import { describe, expect, it } from 'vitest';
import { isMediaKey, mediaKeyFromUrl, mediaUrl } from '../src/index';

const KEY = '0b9f6c1e-1111-4222-8333-444455556666.webp';

describe('media keys', () => {
  it('accepts a lower-case uuid.webp and builds its URL', () => {
    expect(isMediaKey(KEY)).toBe(true);
    expect(mediaUrl(KEY)).toBe(`/media/${KEY}`);
    expect(mediaKeyFromUrl(`/media/${KEY}`)).toBe(KEY);
  });

  it.each([
    '',
    'logo.webp',
    KEY.toUpperCase(),
    KEY.replace('.webp', '.png'),
    `../${KEY}`,
    `${KEY}\n`,
    `${KEY}/..`,
  ])('refuses %j', (value) => {
    expect(isMediaKey(value)).toBe(false);
  });

  it.each([null, KEY, `/elsewhere/${KEY}`, `https://example.com/media/${KEY}`, '/media/../.env'])(
    'takes no key from %j',
    (url) => {
      expect(mediaKeyFromUrl(url)).toBeNull();
    },
  );
});
