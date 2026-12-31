import { amountsAfter, amountsOfQuantities, type BudgetAmounts } from './amounts';
import { leavesOf } from './costLinks';
import { editBudget, pathTo, type BudgetChange } from './editBudget';
import { roundTo } from './measurement';
import type { Budget } from './types';

export interface AdjustOptions {
  /** A chapter, or '' for the whole budget. */
  scope: string;
  target: number;
  /** What has to come to the target. `total` is only for the whole budget: with overhead, profit, discount and VAT. */
  figure: 'pem' | 'pec' | 'total';
  /** Items, or chapters with all they have, whose price stays. */
  excluded: ReadonlySet<string>;
}

export interface Adjustment {
  change: BudgetChange;
  budget: Budget;
  amounts: BudgetAmounts;
  before: number;
  reached: number;
  /** What the rounding of the prices leaves: `target - reached`. */
  gap: number;
  /** Items with another price. */
  count: number;
  /** Items whose price stays because it is also the price of something out of here. */
  shared: number;
}

export type AdjustRefusal = 'nothing' | 'impossible' | 'badNumber';

/**
 * Multiplies the prices by the same number, so that the total is the one wanted. Prices have cents, so it may
 * not be reached: then some of them move one more, from the largest quantity to the smallest.
 */
export function adjustBudget(read: { budget: Budget; amounts: BudgetAmounts }, options: AdjustOptions): Adjustment | { refused: AdjustRefusal } {
  const { budget, amounts } = read;
  const { scope, target, figure, excluded } = options;
  if (!Number.isFinite(target) || target < 0) return { refused: 'badNumber' };
  const inScope = leavesOf(pathTo(budget.root, scope).at(-1)!);
  const left = (id: string) => excluded.has('') || id.split('/').some((_, i, all) => excluded.has(all.slice(0, i + 1).join('/')));

  const inside = new Set(inScope.filter((i) => !left(i.id)).map((i) => i.id));
  const outside = new Set(leavesOf(budget.root).filter((i) => !inside.has(i.id)).map((i) => i.concept));
  for (const c of Object.values(budget.concepts)) for (const l of c.breakdown) outside.add(l.code);
  const quantities = new Map<string, number>();
  const prices = new Map<string, number>();
  let shared = 0;
  for (const item of inScope) {
    const price = amounts.items.get(item.id)?.price ?? 0;
    if (!inside.has(item.id) || amounts.percentItems.has(item.id) || price === 0) continue;
    if (outside.has(item.concept)) {
      shared++;
      continue;
    }
    prices.set(item.concept, price);
    quantities.set(item.concept, (quantities.get(item.concept) ?? 0) + item.quantity);
  }
  if (![...quantities.values()].some((q) => q !== 0)) return { refused: 'nothing' };

  const { overhead, profit, discount, vat } = budget.rates;
  const pec = 1 + (overhead + profit) / 100;
  const over = figure === 'pem' ? 1 : figure === 'pec' ? pec : pec * (1 - discount / 100) * (1 + vat / 100);
  // With everything taken off, no price changes the total.
  if (!(over > 0)) return { refused: 'impossible' };
  const wanted = target / over;
  const valueIn = (of: BudgetAmounts) => (scope !== '' || figure === 'pem' ? (of.items.get(scope)?.amount ?? 0) : of[figure]);

  /** Of the scope, with those prices. Quicker than changing the budget. */
  const trial = new Map(amounts.items);
  const items = inScope.filter((i) => prices.has(i.concept) && inside.has(i.id));
  const measure = (of: ReadonlyMap<string, number>): number => {
    for (const item of items) trial.set(item.id, { price: of.get(item.concept)!, amount: 0 });
    const { percentItems } = amounts;
    return amountsOfQuantities(budget, { items: trial, percentItems }, (i) => i.quantity).get(scope)?.amount ?? 0;
  };
  const step = 10 ** -Math.abs(budget.decimals.itemPrice);
  const times = (k: number) => new Map([...prices].map(([key, price]) => [key, roundTo(price * k, budget.decimals.itemPrice)]));

  const start = measure(prices);
  const none = measure(times(0));
  if (start === none) return { refused: 'nothing' };
  let k = (wanted - none) / (start - none);
  if (!(k > 0)) return { refused: 'impossible' };
  let best = times(k);
  let value = measure(best);
  // The percentages of other items and the rounding move it a little.
  for (let i = 0; i < 6 && Math.abs(wanted - value) > step / 2 && value !== none; i++) {
    const next = (k * (wanted - none)) / (value - none);
    if (!(next > 0) || next === k) break;
    k = next;
    const other = times(k);
    const reached = measure(other);
    if (Math.abs(wanted - reached) >= Math.abs(wanted - value)) break;
    best = other;
    value = reached;
  }

  let rest = wanted - value;
  // What one item adds is worth more in the total, when there are percentages of it.
  const weight = start - none === 0 ? 1 : (start - none) / [...prices].reduce((sum, [key, p]) => sum + p * quantities.get(key)!, 0) || 1;
  const nudged = new Map(best);
  for (const [key, quantity] of [...quantities].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))) {
    const worth = Math.abs(quantity) * step * weight;
    if (worth === 0 || worth > Math.abs(rest) * (1 + 1e-9) + step / 100) continue;
    const up = Math.sign(rest) * Math.sign(quantity);
    const price = roundTo(nudged.get(key)! + up * step, budget.decimals.itemPrice);
    if (price <= 0 !== prices.get(key)! <= 0) continue;
    nudged.set(key, price);
    rest -= Math.sign(rest) * worth;
  }
  if (Math.abs(wanted - measure(nudged)) < Math.abs(wanted - value)) best = nudged;

  const changes = [...best].filter(([key, price]) => price !== prices.get(key));
  const change: BudgetChange = { do: 'prices', prices: changes };
  const edited = editBudget(read, change);
  const after = amountsAfter(read, edited.budget, edited.changed);
  const reached = valueIn(after);
  return {
    change,
    budget: edited.budget,
    amounts: after,
    before: valueIn(amounts),
    reached,
    gap: roundTo(target - reached, budget.decimals.amount),
    count: changes.length,
    shared
  };
}
