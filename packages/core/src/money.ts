import { CURRENCIES, type CurrencyCode } from './currency';

export type Money = { amountMinor: number; currency: CurrencyCode };

export class CurrencyMismatchError extends Error {
  constructor(
    public readonly left: CurrencyCode,
    public readonly right: CurrencyCode,
  ) {
    super(`Currency mismatch: ${left} vs ${right}`);
    this.name = 'CurrencyMismatchError';
  }
}

export function money(amountMinor: number, currency: CurrencyCode): Money {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(`amountMinor must be a safe integer, got ${amountMinor}`);
  }
  return { amountMinor, currency };
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

/**
 * Takes `basisPoints` (1 bp = 0.01%) of `m`, rounded half-up away from zero to the minor unit.
 * Uses BigInt internally so the intermediate product cannot lose precision.
 */
export function percentOf(m: Money, basisPoints: number): Money {
  if (!Number.isSafeInteger(basisPoints)) {
    throw new RangeError(`basisPoints must be a safe integer, got ${basisPoints}`);
  }
  const product = BigInt(m.amountMinor) * BigInt(basisPoints);
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + 5000n) / 10000n;
  return money(Number(negative ? -rounded : rounded), m.currency);
}

export function formatMoney(m: Money, locale = 'en'): string {
  const { minorUnits, symbol, symbolSpacing } = CURRENCIES[m.currency];
  const negative = m.amountMinor < 0;
  const abs = BigInt(Math.abs(m.amountMinor));
  const factor = 10n ** BigInt(minorUnits);
  const whole = new Intl.NumberFormat(locale, { useGrouping: true }).format(abs / factor);
  let number = whole;
  if (minorUnits > 0) {
    const decimal =
      new Intl.NumberFormat(locale, { minimumFractionDigits: 1 })
        .formatToParts(1.1)
        .find((p) => p.type === 'decimal')?.value ?? '.';
    number += decimal + (abs % factor).toString().padStart(minorUnits, '0');
  }
  return `${negative ? '-' : ''}${symbol}${symbolSpacing ? ' ' : ''}${number}`;
}
