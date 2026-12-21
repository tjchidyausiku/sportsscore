export type CurrencyCode = 'USD' | 'ZWG';

export interface CurrencyInfo {
  /** Digits after the decimal separator (minor units per major = 10^minorUnits). */
  minorUnits: number;
  symbol: string;
  /** Whether a space separates the symbol from the number (e.g. "ZiG 25.50" vs "$25.50"). */
  symbolSpacing: boolean;
}

/** Add new SADC currencies here. */
export const CURRENCIES: Record<CurrencyCode, CurrencyInfo> = {
  USD: { minorUnits: 2, symbol: '$', symbolSpacing: false },
  ZWG: { minorUnits: 2, symbol: 'ZiG', symbolSpacing: true },
};
