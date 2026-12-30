import { budgetAmounts, type BudgetAmounts } from './amounts';
import { NotBc3Error, parseBc3, type Bc3Import } from './bc3Read';
import type { Bc3Charset } from './charset';

export interface ReadBudget extends Bc3Import {
  amounts: BudgetAmounts;
}

export type BudgetReadResult = { ok: true; value: ReadBudget } | { ok: false; notBc3: boolean };

/** A file and its amounts, as a value that can cross from a Worker: errors lose their class there. */
export function readBudget(bytes: Uint8Array, charset?: Bc3Charset): BudgetReadResult {
  try {
    const read = parseBc3(bytes, charset);
    return { ok: true, value: { ...read, amounts: budgetAmounts(read.budget) } };
  } catch (err) {
    return { ok: false, notBc3: err instanceof NotBc3Error };
  }
}
