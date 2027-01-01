import { conceptOf, type Budget, type BudgetItem } from './types';

/** A line of the budget table. */
export interface BudgetRow {
  item: BudgetItem;
  depth: number;
  expanded: boolean;
}

/** Lower case and without accents: `HORMIGÓN` is found by `hormigon`. */
export const searchable = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** What the file calls something: the first line of its text when it has no summary. */
export function titleOf(budget: Pick<Budget, 'concepts'>, key: string): string {
  const concept = conceptOf(budget, key);
  return concept?.summary || (concept?.text ?? '').trim().split(/\r?\n/)[0];
}

/** An item by its id, or null when the budget has none. */
export function findItem(root: BudgetItem, id: string): BudgetItem | null {
  const stack = [root];
  for (let item = stack.pop(); item; item = stack.pop()) {
    if (item.id === id) return item;
    // Ids are paths: only these can contain it.
    for (const child of item.children) if (id === child.id || id.startsWith(`${child.id}/`)) stack.push(child);
  }
  return null;
}

/** Chapters that are open at first: all in a small budget, or else none. */
export function firstExpanded(root: BudgetItem, limit = 150): Set<string> {
  const chapters: string[] = [];
  let rows = 0;
  const stack = [...root.children];
  for (let item = stack.pop(); item; item = stack.pop()) {
    if (++rows > limit) return new Set();
    if (item.children.length > 0) chapters.push(item.id);
    for (const child of item.children) stack.push(child);
  }
  return new Set(chapters);
}

/**
 * The lines to show, from top to bottom, without the root. A search shows what matches with the
 * chapters that lead to it, open or not, and the whole content of a chapter that matches. With `only`,
 * no other items are shown.
 */
export function budgetRows(budget: Budget, expanded: ReadonlySet<string>, query = '', only?: ReadonlySet<string>): BudgetRow[] {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  const rows: BudgetRow[] = [];
  const matches = (item: BudgetItem) => {
    const text = searchable(`${item.code} ${titleOf(budget, item.concept)}`);
    return words.every((word) => text.includes(word));
  };
  const visit = (item: BudgetItem, depth: number, inside: boolean): boolean => {
    const at = rows.length;
    const found = inside || matches(item);
    const open = item.children.length > 0 && (words.length > 0 || only !== undefined || expanded.has(item.id));
    rows.push({ item, depth, expanded: open });
    let below = false;
    if (open) for (const child of item.children) below = visit(child, depth + 1, found) || below;
    if (only ? below || (found && only.has(item.id)) : found || below) return true;
    rows.length = at;
    return false;
  };
  for (const item of budget.root.children) visit(item, 0, words.length === 0);
  return rows;
}
