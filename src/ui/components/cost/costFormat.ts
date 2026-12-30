import type { Budget } from '../../../domain/cost/types';
import { formatNumber } from '../../i18n';

type Money = Pick<Budget, 'currency' | 'decimals'>;

/** An amount in the currency of the budget. Old files name none, and then it is a plain number. */
export function formatMoney(value: number, budget: Money, decimals = Math.abs(budget.decimals.amount)): string {
  const digits = { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true };
  if (/^[A-Z]{3}$/.test(budget.currency)) {
    return formatNumber(value, { ...digits, style: 'currency', currency: budget.currency });
  }
  return formatNumber(value, digits);
}

export function formatQuantity(value: number, budget: Money): string {
  const decimals = Math.abs(budget.decimals.quantity);
  return formatNumber(value, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: true });
}

/** A figure as the file gives it, without zeros at the end. */
export const formatPlain = (value: number): string => formatNumber(value, { maximumFractionDigits: 6 });

/** The part of a total, or nothing when there is no total. */
export function formatShare(value: number, total: number): string {
  if (total === 0) return '';
  return formatNumber(value / total, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
