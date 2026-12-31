import type { BudgetAmounts } from '../../domain/cost/amounts';
import { exportBudgetExcel, type BudgetExcelOptions } from '../../domain/cost/budgetExcel';
import type { BudgetReportOptions } from '../../domain/cost/budgetReport';
import type { Budget } from '../../domain/cost/types';
import { budgetReportToPdf } from './budgetPdf';
import type { ReportWorkerRequest, ReportWorkerResponse } from './budgetReport.worker';

export interface GeneratedReportFile {
  bytes: Uint8Array;
  pageCount?: number;
  unencodableChars?: string[];
}

function runInWorker(
  request: ReportWorkerRequest,
  signal?: AbortSignal
): Promise<GeneratedReportFile> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./budgetReport.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort);

    worker.onmessage = ({ data }: MessageEvent<ReportWorkerResponse>) => {
      cleanup();
      if (data.ok) {
        resolve({
          bytes: data.bytes,
          pageCount: data.pageCount,
          unencodableChars: data.unencodableChars
        });
      } else {
        reject(new Error(data.error));
      }
    };
    worker.onerror = (event) => {
      cleanup();
      reject(new Error(event.message || 'Worker error'));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new Error('Worker message error'));
    };
    worker.postMessage(request);
  });
}

/**
 * Generates a budget PDF report in a dedicated Web Worker so 60,000-item budgets
 * never block the main UI thread. Falls back to direct execution when `Worker` is unavailable.
 */
export async function generateBudgetPdfInWorker(
  budget: Budget,
  amounts: BudgetAmounts,
  options: BudgetReportOptions,
  signal?: AbortSignal
): Promise<GeneratedReportFile> {
  if (typeof Worker !== 'undefined') {
    return runInWorker({ kind: 'pdf', budget, amounts, options }, signal);
  }
  const result = budgetReportToPdf(budget, amounts, options);
  return {
    bytes: result.bytes,
    pageCount: result.pageCount,
    unencodableChars: result.unencodableChars
  };
}

/**
 * Generates a formula-driven `.xlsx` budget workbook in a dedicated Web Worker so 60,000-item
 * budgets never freeze the UI. Falls back to direct execution when `Worker` is unavailable.
 */
export async function generateBudgetExcelInWorker(
  budget: Budget,
  amounts: BudgetAmounts,
  options: BudgetExcelOptions,
  signal?: AbortSignal
): Promise<GeneratedReportFile> {
  if (typeof Worker !== 'undefined') {
    return runInWorker({ kind: 'excel', budget, amounts, options }, signal);
  }
  const bytes = await exportBudgetExcel(budget, amounts, options);
  return { bytes };
}
