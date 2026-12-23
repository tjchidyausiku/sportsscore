import { describe, expect, it } from 'vitest';
import { changedOrNull, changedValue } from '../lib/forms';

describe('changedValue', () => {
  it('is undefined while the input is as it was filled', () => {
    expect(changedValue({ name: 'A', nameWas: 'A' }, 'name')).toBeUndefined();
    expect(changedValue({ name: '', nameWas: '' }, 'name')).toBeUndefined();
    expect(changedValue({ name: 'B', nameWas: 'A' }, 'name')).toBe('B');
    expect(changedValue({ name: '', nameWas: 'A' }, 'name')).toBe('');
  });

  it('does not take the spelling of line breaks for a change', () => {
    expect(changedValue({ about: 'a\r\n\r\nb', aboutWas: 'a\n\nb' }, 'about')).toBeUndefined();
    expect(changedValue({ about: 'a\nb', aboutWas: 'a\r\nb' }, 'about')).toBeUndefined();
    expect(changedValue({ about: 'a\r\nb', aboutWas: 'a b' }, 'about')).toBe('a\r\nb');
  });

  it('changedOrNull tells cleared from unchanged', () => {
    expect(changedOrNull({ x: '', xWas: 'A' }, 'x')).toBeNull();
    expect(changedOrNull({ x: '', xWas: '' }, 'x')).toBeUndefined();
    expect(changedOrNull({ x: 'B', xWas: '' }, 'x')).toBe('B');
  });
});
