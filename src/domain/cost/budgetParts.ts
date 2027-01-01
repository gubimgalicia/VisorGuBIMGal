import type { ItemAmount } from './amounts';
import type { BudgetReadResult, ReadBudget } from './readBudget';
import type { BudgetItem, Concept } from './types';

/** A piece of a budget. A big one takes the page a second to receive whole, and nothing moves meanwhile. */
export type BudgetPart =
  | { concepts: Array<[string, Concept]> }
  | { amounts: Array<[string, ItemAmount]> }
  | { chapters: BudgetItem[] }
  /** The last one: everything that is left. */
  | { rest: BudgetReadResult };

const PER_PART = 2000;

function* slices<T>(all: readonly T[]): Generator<T[]> {
  for (let i = 0; i < all.length; i += PER_PART) yield all.slice(i, i + PER_PART);
}

const sizeOf = (item: BudgetItem): number =>
  item.children.reduce((sum, child) => sum + sizeOf(child), 1 + item.lines.length);

export function* splitBudget(result: BudgetReadResult): Generator<BudgetPart> {
  if (!result.ok) {
    yield { rest: result };
    return;
  }
  const { budget, amounts } = result.value;
  for (const concepts of slices(Object.entries(budget.concepts))) yield { concepts };
  for (const items of slices([...amounts.items])) yield { amounts: items };
  let chapters: BudgetItem[] = [];
  let size = 0;
  for (const chapter of budget.root.children) {
    chapters.push(chapter);
    size += sizeOf(chapter);
    if (size < PER_PART) continue;
    yield { chapters };
    chapters = [];
    size = 0;
  }
  if (chapters.length > 0) yield { chapters };
  const rest: ReadBudget = {
    ...result.value,
    budget: { ...budget, concepts: {}, root: { ...budget.root, children: [] } },
    amounts: { ...amounts, items: new Map() }
  };
  yield { rest: { ok: true, value: rest } };
}

/** Puts the parts together again. The result comes with the last one. */
export function budgetJoiner(): (part: BudgetPart) => BudgetReadResult | null {
  const concepts: Array<[string, Concept]> = [];
  const items = new Map<string, ItemAmount>();
  const chapters: BudgetItem[] = [];
  return (part) => {
    if ('concepts' in part) for (const entry of part.concepts) concepts.push(entry);
    else if ('amounts' in part) for (const [id, amount] of part.amounts) items.set(id, amount);
    else if ('chapters' in part) for (const chapter of part.chapters) chapters.push(chapter);
    else {
      const { rest } = part;
      if (!rest.ok) return rest;
      const { budget, amounts } = rest.value;
      budget.concepts = Object.fromEntries(concepts);
      budget.root.children = chapters;
      amounts.items = items;
      return rest;
    }
    return null;
  };
}
