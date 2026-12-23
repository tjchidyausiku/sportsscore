import { describe, expect, it } from 'vitest';
import { isHexColour, textOn } from '../src/index';

describe('isHexColour', () => {
  it.each(['#000000', '#ffffff', '#0b3d91'])('accepts %s', (v) => {
    expect(isHexColour(v)).toBe(true);
  });

  it.each([
    'red',
    '#fff',
    '#12345g',
    '#123456;x',
    '#ABCDEF',
    '123456',
    ' #123456',
    '#123456\n',
    '',
  ])('rejects %j', (v) => {
    expect(isHexColour(v)).toBe(false);
  });
});

describe('textOn', () => {
  it.each([
    ['#ffff00', '#000000'],
    ['#ffffff', '#000000'],
    ['#0b3d91', '#ffffff'],
    ['#000000', '#ffffff'],
    // Either side of the crossover, where black and white contrast equally.
    ['#767676', '#000000'],
    ['#747474', '#ffffff'],
  ])('on %s is %s', (background, text) => {
    expect(textOn(background)).toBe(text);
  });
});
