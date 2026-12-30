import { splitBudget } from '../../domain/cost/budgetParts';
import type { Bc3Charset } from '../../domain/cost/charset';
import { readBudget } from '../../domain/cost/readBudget';

export interface BudgetRequest {
  bytes: Uint8Array;
  charset?: Bc3Charset;
}

self.onmessage = ({ data }: MessageEvent<BudgetRequest>) => {
  for (const part of splitBudget(readBudget(data.bytes, data.charset))) self.postMessage(part);
};
