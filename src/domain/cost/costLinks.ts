import type { BudgetAmounts } from './amounts';
import { lineValue } from './measurement';
import type { Budget, BudgetItem } from './types';

/** What an element has of an item. Null: they are linked, but the budget does not say how much. */
export interface ElementShare {
  item: BudgetItem;
  /** Part of the item, 0 to 1 but for deductions. */
  share: number | null;
  quantity: number | null;
  amount: number | null;
}

/** Which elements of the model each item measures, and the other way round. */
export interface CostLinks {
  byGuid: ReadonlyMap<string, readonly ElementShare[]>;
  /** By `BudgetItem.id`. Only the items that name some element. */
  guids: ReadonlyMap<string, readonly string[]>;
  /** The items with each code: the same one may be in several chapters. */
  byCode: ReadonlyMap<string, readonly BudgetItem[]>;
}

/** The items under a chapter, in order, or the item itself. */
export function leavesOf(item: BudgetItem): BudgetItem[] {
  const leaves: BudgetItem[] = [];
  const stack = [item];
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (!next.chapter) leaves.push(next);
    for (let i = next.children.length - 1; i >= 0; i--) stack.push(next.children[i]);
  }
  return leaves;
}

/**
 * Each line gives its elements their part of the item; a line for several is split evenly. What the lines
 * without elements measure stays out: it is not the cost of any element.
 */
export function costLinks(budget: Budget, amounts: BudgetAmounts): CostLinks {
  const byGuid = new Map<string, ElementShare[]>();
  const guids = new Map<string, string[]>();
  const byCode = new Map<string, BudgetItem[]>();
  for (const item of leavesOf(budget.root)) {
    const same = byCode.get(item.code);
    if (same) same.push(item);
    else byCode.set(item.code, [item]);

    const measured = new Map<string, number>();
    let total = 0;
    for (const line of item.lines) {
      const value = lineValue(line) ?? 0;
      total += value;
      const elements = new Set(line.guids.map((g) => g.trim()).filter(Boolean));
      for (const guid of elements) measured.set(guid, (measured.get(guid) ?? 0) + value / elements.size);
    }
    if (measured.size === 0) continue;
    guids.set(item.id, [...measured.keys()]);
    const amount = amounts.items.get(item.id)?.amount ?? 0;
    for (const [guid, value] of measured) {
      const part = total === 0 ? null : value / total;
      const share: ElementShare = {
        item,
        share: part,
        quantity: part === null ? null : part * item.quantity,
        amount: part === null ? null : part * amount
      };
      const shares = byGuid.get(guid);
      if (shares) shares.push(share);
      else byGuid.set(guid, [share]);
    }
  }
  return { byGuid, guids, byCode };
}

/** Property of an IFC element with the codes of its items (annex 9 of FIEBDC-3). */
export const isCodeProperty = (name: string): boolean => name.trim().toUpperCase() === 'BC3';

export const codesOf = (value: string): string[] => [
  ...new Set(
    value
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean)
  )
];

/**
 * The items of an element: those that measure it and, without a share, the others that its property names.
 * A code that is in several chapters says nothing about which one, so it gives them all.
 */
export function itemsOfElement(links: CostLinks, guid: string | undefined, codes: readonly string[]): ElementShare[] {
  const shares = [...(links.byGuid.get(guid?.trim() ?? '') ?? [])];
  const known = new Set(shares.map((s) => s.item.code));
  for (const code of codes) {
    if (known.has(code)) continue;
    known.add(code);
    for (const item of links.byCode.get(code) ?? []) shares.push({ item, share: null, quantity: null, amount: null });
  }
  return shares;
}
