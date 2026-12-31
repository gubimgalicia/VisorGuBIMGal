import type { BudgetAmounts } from '../../domain/cost/amounts';
import { exportBudgetExcel, type BudgetExcelOptions } from '../../domain/cost/budgetExcel';
import type { BudgetReportOptions } from '../../domain/cost/budgetReport';
import type { Budget } from '../../domain/cost/types';
import { budgetReportToPdf } from './budgetPdf';

export type ReportWorkerRequest =
  | {
      kind: 'pdf';
      budget: Budget;
      amounts: BudgetAmounts;
      options: BudgetReportOptions;
    }
  | {
      kind: 'excel';
      budget: Budget;
      amounts: BudgetAmounts;
      options: BudgetExcelOptions;
    };

export type ReportWorkerResponse =
  | {
      ok: true;
      bytes: Uint8Array;
      pageCount?: number;
      unencodableChars?: string[];
    }
  | {
      ok: false;
      error: string;
    };

self.onmessage = async ({ data }: MessageEvent<ReportWorkerRequest>) => {
  try {
    if (data.kind === 'pdf') {
      const result = budgetReportToPdf(data.budget, data.amounts, data.options);
      const response: ReportWorkerResponse = {
        ok: true,
        bytes: result.bytes,
        pageCount: result.pageCount,
        unencodableChars: result.unencodableChars
      };
      (self as unknown as Worker).postMessage(response, [result.bytes.buffer]);
      return;
    }
    const bytes = await exportBudgetExcel(data.budget, data.amounts, data.options);
    const response: ReportWorkerResponse = { ok: true, bytes };
    (self as unknown as Worker).postMessage(response, [bytes.buffer]);
  } catch (err) {
    const response: ReportWorkerResponse = {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
    (self as unknown as Worker).postMessage(response);
  }
};
