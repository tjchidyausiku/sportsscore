import { describe, expect, it } from 'vitest';
import { mailtoHref, telHref } from '../lib/contact';

describe('mailtoHref', () => {
  it('keeps an ordinary address readable', () => {
    expect(mailtoHref('info@example.com')).toBe('mailto:info@example.com');
  });

  it('encodes characters that would start headers or escapes', () => {
    expect(mailtoHref('a?bcc=x&b%41+c@example.com')).toBe(
      'mailto:a%3Fbcc%3Dx%26b%2541%2Bc@example.com',
    );
    expect(mailtoHref('"a@b"@example.com')).toBe('mailto:%22a%40b%22@example.com');
  });
});

describe('telHref', () => {
  it.each([
    ['+263 77 000 0000', 'tel:+263770000000'],
    ['(024) 270-1234', 'tel:0242701234'],
    ['+44 (0)20 7946 0000', 'tel:+442079460000'],
  ])('%s dials %s', (phone, href) => expect(telHref(phone)).toBe(href));

  it.each(['0771 / 0772', 'ask for Rudo', '12', '077 123 4567 ext 5', '077;ext=1', '+', '*#06#'])(
    'offers no link for %j, which is not one plain number',
    (phone) => expect(telHref(phone)).toBeNull(),
  );
});
