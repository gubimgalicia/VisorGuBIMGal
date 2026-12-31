import type { BudgetPatch } from './budgetPatch';
import { readWith } from './budgetStep';
import { writeBc3, type Bc3WriteWarning } from './bc3Write';
import type { Bc3Charset } from './charset';
import { budgetToSave } from './editBudget';
import { readBudget } from './readBudget';
import type { BudgetItem } from './types';

export interface SavedBudget {
  bytes: Uint8Array;
  charset: Bc3Charset;
  warnings: Bc3WriteWarning[];
  /** Items that are not read back with the same amount, or not at all. It should be none. */
  different: string[];
  /** The total as it is read back is another one. */
  pem: { now: number; read: number } | null;
}

/**
 * The file that was opened with the changes that were made to it, as a new file. It is read again before
 * anybody trusts it. Null when the file cannot be read or the changes are of another one.
 */
export function saveBudget(file: Uint8Array, charset: Bc3Charset | null, patch: BudgetPatch): SavedBudget | null {
  const opened = readBudget(file, charset ?? undefined);
  if (!opened.ok) return null;
  const now = readWith(opened.value, patch);
  if (!now) return null;
  const budget = budgetToSave(now, opened.value);
  let used = opened.value.charset;
  let written = writeBc3(budget, { charset: used });
  if (written.warnings.some((w) => w.kind === 'charset')) {
    // A letter that the old character set does not have would be lost.
    used = 'UTF-8';
    written = writeBc3(budget, { charset: used });
  }
  let again = readBudget(written.bytes);
  if (used !== 'UTF-8' && again.ok && again.value.charset !== used && written.bytes.some((b) => b > 127)) {
    // Few letters with accents, and this reader, for one, would take them for others.
    used = 'UTF-8';
    written = writeBc3(budget, { charset: used });
    again = readBudget(written.bytes);
  }
  const different: string[] = [];
  const read = again.ok ? again.value.amounts : null;
  const look = (item: BudgetItem) => {
    if (read?.items.get(item.id)?.amount !== now.amounts.items.get(item.id)?.amount) different.push(item.id);
    item.children.forEach(look);
  };
  look(now.budget.root);
  if (read && read.items.size > now.amounts.items.size) {
    for (const id of read.items.keys()) if (!now.amounts.items.has(id)) different.push(id);
  }
  const pem = read?.pem ?? 0;
  return { ...written, charset: used, different, pem: pem === now.amounts.pem ? null : { now: now.amounts.pem, read: pem } };
}
