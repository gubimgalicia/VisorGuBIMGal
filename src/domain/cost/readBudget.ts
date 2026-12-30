import { budgetAmounts, priceMismatches, type BudgetAmounts } from './amounts';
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
    const amounts = budgetAmounts(read.budget);
    const prices = priceMismatches(read.budget, amounts);
    const samples = prices.slice(0, 20).map(({ item, written, used }) => ({ record: 0, about: `${item.code}: ${written} / ${used}` }));
    const warnings = prices.length > 0 ? [...read.warnings, { kind: 'priceMismatch' as const, count: prices.length, samples }] : read.warnings;
    return { ok: true, value: { ...read, warnings, amounts } };
  } catch (err) {
    return { ok: false, notBc3: err instanceof NotBc3Error };
  }
}
