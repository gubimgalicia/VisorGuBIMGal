import { amountsAfter, amountsOfQuantities, totalsOf, type BudgetAmounts, type ItemAmount } from './amounts';
import { extraOf, type ExtraRow } from './budgetExtras';
import { leavesOf } from './costLinks';
import { editBudget, pathTo, type BudgetChange } from './editBudget';
import { roundTo } from './measurement';
import type { Budget, BudgetItem } from './types';

/**
 * What the work costs the builder, next to what it is sold for. The cost of one unit is a table of
 * `budgetExtras.ts`, by concept, with the decimals of the prices of the budget.
 */
export interface ItemMargin {
  cost: number;
  /** What is sold of all that has a cost. The rest says nothing of the margin. */
  sale: number;
  /** Items with a quantity and no cost, in a chapter; and 1 in an item that is one of them. */
  missing: number;
}

export interface BudgetMargins {
  /** By `BudgetItem.id`, chapters and root included. */
  items: ReadonlyMap<string, ItemMargin>;
  /** Items without a cost, in the order of the budget. */
  missing: readonly string[];
  /** What is charged for what has a cost: with overhead and profit, less the discount of the bid, without VAT. */
  contract: number;
}

type ReadAmounts = { budget: Budget; amounts: BudgetAmounts };

export const costOf = (budget: Budget, item: Pick<BudgetItem, 'concept'>): number | undefined => extraOf(budget, 'costs', item.concept);

/** Sale divided by cost. Null without a cost, or when one of them is nothing or less: it would say nothing. */
export const kOf = (sale: number, cost: number): number | null => (cost > 0 && sale >= 0 ? sale / cost : null);
export const marginOf = ({ sale, cost }: Pick<ItemMargin, 'sale' | 'cost'>, { decimals }: Pick<Budget, 'decimals'>): number => roundTo(sale - cost, decimals.amount);

/** The costs as prices of the budget, to work amounts out of them. A percentage has the price of what it applies to. */
export function costPrices({ budget, amounts: { percentItems } }: ReadAmounts): Pick<BudgetAmounts, 'items' | 'percentItems'> {
  const items = new Map<string, ItemAmount>();
  for (const item of leavesOf(budget.root)) {
    const cost = percentItems.has(item.id) ? 0 : costOf(budget, item);
    if (cost !== undefined) items.set(item.id, { price: cost, amount: 0 });
  }
  return { items, percentItems };
}

/** Of every item, every chapter and the whole. Null when nothing has a cost. A percentage costs that part of what its items cost. */
export function budgetMargins({ budget, amounts }: ReadAmounts): BudgetMargins | null {
  if (!budget.extras?.costs) return null;
  const prices = costPrices({ budget, amounts });
  const known = prices.items;
  const quantityOf = (item: BudgetItem) => (known.has(item.id) ? item.quantity : 0);
  const costs = amountsOfQuantities(budget, prices, quantityOf);
  const sales = amountsOfQuantities(budget, amounts, quantityOf);

  const items = new Map<string, ItemMargin>();
  const missing: string[] = [];
  const visit = (item: BudgetItem): number => {
    let count = 0;
    if (item.chapter) for (const child of item.children) count += visit(child);
    else if (!known.has(item.id) && item.quantity !== 0) {
      count = 1;
      missing.push(item.id);
    }
    items.set(item.id, { cost: costs.get(item.id)?.amount ?? 0, sale: sales.get(item.id)?.amount ?? 0, missing: count });
    return count;
  };
  visit(budget.root);
  const { pec, discount } = totalsOf(budget, items.get(budget.root.id)!.sale);
  return { items, missing, contract: roundTo(pec - discount, budget.decimals.amount) };
}

export interface CostTool {
  /** `costs`: what each one costs is its price divided by K. `prices`: its price is what it costs, times K. */
  write: 'costs' | 'prices';
  /** A chapter, or '' for the whole budget. */
  scope: string;
  k: number;
  /** Writing costs: those that have one get another. */
  overwrite: boolean;
}

export interface CostToolResult {
  change: BudgetChange;
  /** How many concepts have another cost, or another price. */
  count: number;
  /** Items that stay because they are also somewhere that is not to be changed. */
  shared: number;
  /** Items that have no price to work the cost out of, or no cost to work the price out of. */
  without: number;
  before: number;
  now: number;
}

/** Costs out of the prices, or prices out of the costs. `before` and `now`: the PEM of the scope. */
export function applyK(read: ReadAmounts, { write, scope, k, overwrite }: CostTool): CostToolResult | { refused: 'badNumber' | 'nothing' } {
  if (!Number.isFinite(k) || k <= 0) return { refused: 'badNumber' };
  const { budget, amounts } = read;
  const inScope = leavesOf(pathTo(budget.root, scope).at(-1)!).filter((i) => !amounts.percentItems.has(i.id));
  const inside = new Set(inScope.map((i) => i.id));
  const outside = new Set(scope === '' ? [] : leavesOf(budget.root).filter((i) => !inside.has(i.id)).map((i) => i.concept));
  // In a breakdown it is another price that would change with it.
  if (write === 'prices') for (const c of Object.values(budget.concepts)) for (const l of c.breakdown) outside.add(l.code);
  const { itemPrice } = budget.decimals;
  const found = new Map<string, number>();
  let [shared, without] = [0, 0];
  for (const item of inScope) {
    const price = amounts.items.get(item.id)?.price ?? 0;
    const cost = costOf(budget, item);
    if (write === 'costs' ? price === 0 : cost === undefined) without++;
    else if (write === 'costs' && cost !== undefined && !overwrite) continue;
    else if (outside.has(item.concept)) shared++;
    else {
      const value = write === 'costs' ? roundTo(price / k, itemPrice) : roundTo(cost! * k, itemPrice);
      if (value !== (write === 'costs' ? cost : price)) found.set(item.concept, value);
    }
  }
  const value = (of: BudgetAmounts) => of.items.get(scope)?.amount ?? 0;
  const result = { count: found.size, shared, without, before: value(amounts) };
  if (found.size === 0 && shared === 0 && without === inScope.length) return { refused: 'nothing' };
  if (write === 'costs') {
    const rows = [...found].map(([key, cost]): ExtraRow => ['costs', key, cost]);
    return { ...result, change: { do: 'extras', rows }, now: result.before };
  }
  const change: BudgetChange = { do: 'prices', prices: [...found] };
  const edited = editBudget(read, change);
  return { ...result, change, now: value(amountsAfter(read, edited.budget, edited.changed)) };
}
