import { budgetJoiner, type BudgetPart } from '../../domain/cost/budgetParts';
import type { BudgetPatch } from '../../domain/cost/budgetPatch';
import type { Bc3Charset } from '../../domain/cost/charset';
import type { BudgetReadResult } from '../../domain/cost/readBudget';
import type { SavedBudget } from '../../domain/cost/saveBudget';
import type { BudgetRequest } from './budget.worker';

/** Reads a budget in a Worker of its own: a price bank takes seconds. `signal` stops it. */
export function readBudgetInWorker(
  bytes: Uint8Array,
  charset: Bc3Charset | undefined,
  signal: AbortSignal
): Promise<BudgetReadResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./budget.worker.ts', import.meta.url), { type: 'module' });
    const end = (result: BudgetReadResult) => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
      resolve(result);
    };
    const stop = () => end({ ok: false, notBc3: false });
    signal.addEventListener('abort', stop);
    const join = budgetJoiner();
    worker.onmessage = ({ data }: MessageEvent<BudgetPart>) => {
      const result = join(data);
      if (result) end(result);
    };
    // Out of memory, or a Worker that did not load.
    worker.onerror = stop;
    worker.onmessageerror = stop;
    const request: BudgetRequest = { bytes, ...(charset ? { charset } : {}) };
    worker.postMessage(request, [bytes.buffer]);
  });
}

/** The file with these changes, written and read again to check it. Null when it could not be. */
export function saveBudgetInWorker(bytes: Uint8Array, charset: Bc3Charset | undefined, patch: BudgetPatch): Promise<SavedBudget | null> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./budget.worker.ts', import.meta.url), { type: 'module' });
    const end = (result: SavedBudget | null) => {
      worker.terminate();
      resolve(result);
    };
    worker.onmessage = ({ data }: MessageEvent<SavedBudget | null>) => end(data);
    worker.onerror = () => end(null);
    worker.onmessageerror = () => end(null);
    const request: BudgetRequest = { bytes, patch, ...(charset ? { charset } : {}) };
    worker.postMessage(request, [bytes.buffer]);
  });
}
