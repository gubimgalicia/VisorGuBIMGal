import type { Budget } from '../../../domain/cost/types';
import { formatNumber } from '../../i18n';

type Money = Pick<Budget, 'currency'> & { decimals: Pick<Budget['decimals'], 'amount'> };

/** An amount in the currency of the budget. Old files name none, and then it is a plain number. */
export function formatMoney(value: number, budget: Money, decimals = Math.abs(budget.decimals.amount)): string {
  const digits = { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true };
  if (/^[A-Z]{3}$/.test(budget.currency)) {
    return formatNumber(value, { ...digits, style: 'currency', currency: budget.currency });
  }
  return formatNumber(value, digits);
}

export function formatQuantity(value: number, budget: Pick<Budget, 'decimals'>): string {
  const decimals = Math.abs(budget.decimals.quantity);
  return formatNumber(value, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true });
}

/** A figure as the file gives it, without zeros at the end. */
export const formatPlain = (value: number): string => formatNumber(value, { maximumFractionDigits: 6 });

/** A figure to be changed by hand: whole, and written so that `parseAmount` gives it back. `1.234` would be a thousand. */
export const formatEditable = (value: number): string => formatNumber(value, { maximumFractionDigits: 12, useGrouping: false });

/**
 * An amount as people write it: `1.234,5`, `1,234.5`, `1234.50 €`. Null when it is no number. Only a single
 * mark before three digits is doubtful, and then it is read as this language writes thousands.
 */
export function parseAmount(text: string, locale: string): number | null {
  const clean = text.replace(/\s/g, '').replace(/^(?:[A-Z]{3}|[€$£])|(?:[A-Z]{3}|[€$£])$/g, '');
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(clean)) return null;
  const sign = clean.startsWith('-') ? -1 : 1;
  const digits = clean.replace('-', '');
  const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  if (last < 0) return sign * Number(digits);
  const mark = digits[last];
  const thousands = new Intl.NumberFormat(locale, { useGrouping: true }).format(1234567).replace(/\d/g, '')[0];
  /** `0.500` and `1234.567` are not thousands, whatever the language: nobody writes them so. */
  const ungroup = (whole: string, by: string): string | null => {
    const [first, ...groups] = whole.split(by);
    if (groups.length === 0) return /^\d*$/.test(first) ? first : null;
    return /^[1-9]\d{0,2}$/.test(first) && groups.every((g) => /^\d{3}$/.test(g)) ? whole.replaceAll(by, '') : null;
  };
  const repeated = digits.indexOf(mark) !== last;
  const other = mark === '.' ? ',' : '.';
  const asWhole = digits.includes(other) ? null : ungroup(digits, mark);
  if (asWhole !== null && (repeated || mark === thousands)) return sign * Number(asWhole);
  const whole = repeated ? null : ungroup(digits.slice(0, last), other);
  return whole === null ? null : sign * Number(`${whole || '0'}.${digits.slice(last + 1)}`);
}

/** SPI and CPI: 0.996 must not read as on target. */
export function formatIndex(value: number): string {
  const rounded = value < 1 ? Math.floor(value * 100) / 100 : value;
  return formatNumber(rounded, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The part of a total, or nothing when there is no total. */
export function formatShare(value: number, total: number): string {
  if (total === 0) return '';
  const share = value / total;
  // Not `-0,0 %`.
  return formatNumber(Math.abs(share) < 0.0005 ? 0 : share, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
