import { splitBudget } from '../../domain/cost/budgetParts';
import type { BudgetPatch } from '../../domain/cost/budgetPatch';
import type { Bc3Charset } from '../../domain/cost/charset';
import { readBudget } from '../../domain/cost/readBudget';
import { saveBudget } from '../../domain/cost/saveBudget';

export interface BudgetRequest {
  bytes: Uint8Array;
  charset?: Bc3Charset;
  /** To write the budget with these changes, instead of reading it. */
  patch?: BudgetPatch;
}

self.onmessage = ({ data }: MessageEvent<BudgetRequest>) => {
  if (data.patch) self.postMessage(saveBudget(data.bytes, data.charset ?? null, data.patch));
  else for (const part of splitBudget(readBudget(data.bytes, data.charset))) self.postMessage(part);
};
