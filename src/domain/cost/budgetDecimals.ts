import { amountsAfter, type BudgetAmounts } from './amounts';
import { certifiedPem, type Certification } from './certification';
import { leavesOf } from './costLinks';
import { editBudget, hasSum, type BudgetChange } from './editBudget';
import type { ReadBudget } from './readBudget';
import type { BudgetDecimals } from './types';

/** Those that somebody may want to change. The yield of a chapter is always 1. */
export const DECIMAL_FIELDS = [
  'itemPrice', 'simplePrice', 'auxiliaryPrice', 'breakdownAmount', 'amount', 'quantity', 'lineQuantity', 'yield', 'factor', 'units', 'dimensions'
] as const satisfies ReadonlyArray<keyof BudgetDecimals>;
export type DecimalField = (typeof DECIMAL_FIELDS)[number];
export const MAX_DECIMALS = 6;

export interface DecimalsPreview {
  change: BudgetChange;
  before: BudgetAmounts;
  after: BudgetAmounts;
  /** Items with another price, another quantity and another amount. */
  prices: number;
  quantities: number;
  amounts: number;
  /** Quantities written by hand that lose decimals: only undoing it gives them back. */
  cut: number;
  /** The last certification, when what it is worth is another figure. A closed one never is. */
  certified: { number: number; before: number; now: number } | null;
}

/** What the budget would be with those decimals. Null when they are the ones that it has. Throws `EditError`. */
export function previewDecimals(read: ReadBudget, decimals: Partial<BudgetDecimals>, certifications: readonly Certification[] = []): DecimalsPreview | null {
  const { budget, amounts } = read;
  const change: BudgetChange = { do: 'decimals', decimals };
  const edited = editBudget(read, change);
  if (edited.budget.decimals === budget.decimals) return null;
  const after = amountsAfter(read, edited.budget, edited.changed);
  const count = { prices: 0, quantities: 0, amounts: 0, cut: 0 };
  const now = leavesOf(edited.budget.root);
  leavesOf(budget.root).forEach((item, i) => {
    const [was, is] = [amounts.items.get(item.id), after.items.get(item.id)];
    if (was?.price !== is?.price) count.prices++;
    if (was?.amount !== is?.amount) count.amounts++;
    if (item.quantity !== now[i].quantity) count.quantities++;
    if (!hasSum(item.lines) && (item.measured ?? item.quantity) !== (now[i].measured ?? now[i].quantity)) count.cut++;
  });
  const last = certifications.at(-1);
  const [worth, will] = last ? [certifiedPem(budget, amounts, last), certifiedPem(edited.budget, after, last)] : [0, 0];
  return { change, before: amounts, after, ...count, certified: last && worth !== will ? { number: last.number, before: worth, now: will } : null };
}
