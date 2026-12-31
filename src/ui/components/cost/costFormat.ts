import type { Budget } from '../../../domain/cost/types';
import { formatNumber } from '../../i18n';

export { parseAmount } from '../../../domain/cost/amountText';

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
