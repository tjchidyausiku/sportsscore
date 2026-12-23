import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_INTERNAL_API_TOKEN, isLocalUrl } from '../src';

describe('isLocalUrl', () => {
  it.each([
    'http://localhost:3000',
    'https://localhost',
    'http://app.localhost:3000',
    'http://127.0.0.1:3000',
    'http://[::1]:3000',
  ])('%s is this machine', (url) => expect(isLocalUrl(url)).toBe(true));

  it.each([
    'https://sports.example.com',
    'http://10.0.0.5:3000',
    'https://localhost.example.com',
    'https://notlocalhost',
    'https://localhost:3000@example.com',
    'https://example.com/?http://localhost',
  ])('%s is not', (url) => expect(isLocalUrl(url)).toBe(false));
});

it('knows the token that .env.example gives away', () => {
  const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
  expect(example).toContain(`\nINTERNAL_API_TOKEN=${EXAMPLE_INTERNAL_API_TOKEN}\n`);
});
