import { amountsAfter } from './amounts';
import { applyPatch, diffBudgets, inverseIds, isOnlyExtras, renamedKeys, type BudgetPatch, type IdChange } from './budgetPatch';
import { renamedClosed, type Certification } from './certification';
import { editBudget, type BudgetChange } from './editBudget';
import type { ReadBudget } from './readBudget';

/** From one revision of a budget to the next. Null is the file as it was opened. */
export interface BudgetMove {
  from: string | null;
  to: string | null;
  patch: BudgetPatch;
  ids: IdChange;
}

/** The changes of a budget, as the session keeps them: what is different from its file. */
export interface BudgetDraft {
  revision: string;
  /** The revision that the user has in a BC3 file, or null: the file as it was opened. */
  saved: string | null;
  /** The revision whose data, those that a BC3 has no place for, are in a file of their own. */
  dataSaved?: string | null;
  patch: BudgetPatch;
  /** What it has to add up to when it is put back. */
  pem: number;
}

/** A change that can be undone. Only what is different: a hundred copies of a big budget would fill the memory. */
export interface BudgetStep extends BudgetMove {
  back: BudgetPatch;
  /** The item to go to. */
  select?: string;
}

/** Nobody else has the same one, so two budgets with the same file and the same revision are the same. */
export const newRevision = (): string => [...crypto.getRandomValues(new Uint32Array(3))].map((n) => n.toString(36)).join('');

const keysOf = (patch: BudgetPatch): string[] => patch.concepts.map(([key]) => key);

/** Throws `EditError` when it cannot be. */
export function stepOf(read: ReadBudget, change: BudgetChange, from: string | null, to = newRevision()): { read: ReadBudget; step: BudgetStep } | null {
  const { budget, ids, changed, select } = editBudget(read, change);
  const patch = diffBudgets(read.budget, budget, changed);
  if (isOnlyExtras(patch) && !patch.extras) return null;
  const amounts = isOnlyExtras(patch) ? read.amounts : amountsAfter(read, budget, changed);
  const back = diffBudgets(budget, read.budget, changed);
  return { read: { ...read, budget, amounts }, step: { from, to, patch, back, ids, ...(select !== undefined ? { select } : {}) } };
}

/** The budget with those differences, or null when they are of another one. */
export function readWith(read: ReadBudget, patch: BudgetPatch): ReadBudget | null {
  const budget = applyPatch(read.budget, patch);
  return budget && { ...read, budget, amounts: isOnlyExtras(patch) ? read.amounts : amountsAfter(read, budget, keysOf(patch)) };
}

/**
 * Which revision each file has, after a step from the one it had. A step that a file has nothing of leaves it as
 * good as it was: a cost is no reason to save the BC3 again, nor a price to save the costs.
 */
export function savedAfter<T extends { saved: string | null; dataSaved: string | null }>(
  { saved, dataSaved }: T,
  { from, to, patch }: Pick<BudgetMove, 'from' | 'to' | 'patch'>
): { saved: string | null; dataSaved: string | null } {
  return {
    saved: saved === from && isOnlyExtras(patch) ? to : saved,
    dataSaved: dataSaved === from && !patch.extras ? to : dataSaved
  };
}

export const backwards = ({ from, to, patch, back, ids }: BudgetStep): BudgetStep => ({ from: to, to: from, patch: back, back: patch, ids: inverseIds(ids) });

/** What some certifications lost with the items that went away, by number. */
export type LostQuantities = ReadonlyMap<number, Required<Pick<Certification, 'quantities' | 'lines'>>>;

/**
 * The certifications with the names of now, and what they lose. The closed ones lose nothing: they keep what they
 * have of the items that go away, under a name that no other item can take.
 */
export function movedCertifications(
  list: readonly Certification[],
  ids: IdChange,
  restore?: LostQuantities
): { list: readonly Certification[]; lost: LostQuantities } {
  const lost = new Map<number, Required<Pick<Certification, 'quantities' | 'lines'>>>();
  if (ids.moved.size === 0 && !restore?.size) return { list, lost };
  let changed = false;
  const next = list.map((c) => {
    const gone: Required<Pick<Certification, 'quantities' | 'lines'>> = { quantities: {}, lines: {} };
    const back = restore?.get(c.number);
    const note = () => Object.keys(gone.quantities).length > 0 && lost.set(c.number, gone);
    if (c.closed) {
      const renamed = renamedClosed(c, ids, gone.quantities, back?.quantities);
      note();
      changed ||= renamed !== c;
      return renamed;
    }
    let quantities = renamedKeys(c.quantities, ids, gone.quantities);
    let lines = c.lines && renamedKeys(c.lines, ids, gone.lines);
    if (back) {
      // Another item may have that name by now, with its own.
      const free = Object.entries(back.lines).filter(([id]) => !Object.hasOwn(quantities, id));
      if (free.length > 0) lines = { ...Object.fromEntries(free), ...lines };
      quantities = { ...back.quantities, ...quantities };
    }
    note();
    if (quantities === c.quantities && lines === c.lines) return c;
    changed = true;
    const { lines: _, ...others } = c;
    return { ...others, quantities, ...(lines && Object.keys(lines).length > 0 ? { lines } : {}) };
  });
  return { list: changed ? next : list, lost };
}
