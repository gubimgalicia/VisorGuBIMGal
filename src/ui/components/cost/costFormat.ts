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

/**
 * An amount as people write it: `1.234,5`, `1,234.5`, `1234.50 €`. Null when it is no number. Only a single
 * mark before three digits is doubtful, and then it is read as this language writes thousands.
 */
export function parseAmount(text: string, locale: string): number | null {
  const clean = text.replace(/[\s€$£]/g, '');
  if (!/^-?\d[\d.,]*$/.test(clean)) return null;
  const last = Math.max(clean.lastIndexOf('.'), clean.lastIndexOf(','));
  if (last < 0) return Number(clean);
  const mark = clean[last];
  const thousands = new Intl.NumberFormat(locale, { useGrouping: true }).format(1234567).replace(/\d/g, '')[0];
  const both = clean.includes('.') && clean.includes(',');
  const grouped = clean.split(mark).slice(1).every((group) => /^\d{3}$/.test(group));
  const repeated = clean.indexOf(mark) !== last;
  if (repeated && (both || !grouped)) return null;
  const whole = !both && grouped && (repeated || mark === thousands);
  const value = whole
    ? Number(clean.replace(/[.,]/g, ''))
    : Number(`${clean.slice(0, last).replace(/[.,]/g, '')}.${clean.slice(last + 1)}`);
  return Number.isFinite(value) ? value : null;
}

/** SPI and CPI: 0.996 must not read as on target. */
export function formatIndex(value: number): string {
  const rounded = value < 1 ? Math.floor(value * 100) / 100 : value;
  return formatNumber(rounded, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** The part of a total, or nothing when there is no total. */
export function formatShare(value: number, total: number): string {
  if (total === 0) return '';
  return formatNumber(value / total, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
