import { describe, expect, it } from 'vitest';
import { CurrencyMismatchError, addMoney, formatMoney, money, percentOf } from '../src/index';

describe('money', () => {
  it('formats USD with grouping', () => {
    expect(formatMoney(money(150000, 'USD'), 'en')).toBe('$1,500.00');
  });
  it('formats ZWG with spaced symbol', () => {
    expect(formatMoney(money(2550, 'ZWG'), 'en')).toBe('ZiG 25.50');
  });
  it('formats negatives with leading minus', () => {
    expect(formatMoney(money(-500, 'USD'), 'en')).toBe('-$5.00');
  });
  it('rejects mixed-currency addition', () => {
    expect(() => addMoney(money(1, 'USD'), money(1, 'ZWG'))).toThrow(CurrencyMismatchError);
  });
  it('adds same-currency amounts', () => {
    expect(addMoney(money(150, 'USD'), money(275, 'USD'))).toEqual(money(425, 'USD'));
  });
  it('rounds percentOf half-up', () => {
    expect(percentOf(money(999, 'USD'), 500)).toEqual(money(50, 'USD')); // 49.95 -> 50
  });
  it('rounds percentOf half away from zero for negatives', () => {
    expect(percentOf(money(-999, 'USD'), 500)).toEqual(money(-50, 'USD'));
    expect(percentOf(money(-10, 'USD'), 500)).toEqual(money(-1, 'USD')); // -0.5 -> -1
  });
  it('rejects non-integer amounts', () => {
    expect(() => money(1.5, 'USD')).toThrow(RangeError);
  });
  it('rejects unsafe integers and NaN', () => {
    expect(() => money(Number.MAX_SAFE_INTEGER + 1, 'USD')).toThrow(RangeError);
    expect(() => money(NaN, 'USD')).toThrow(RangeError);
  });
});
