import type { BudgetAmounts } from '../../domain/cost/amounts';
import {
  budgetReportToSvgPages,
  type BudgetReportOptions,
  type BudgetReportResult
} from '../../domain/cost/budgetReport';
import { hasCustomFooter } from '../../domain/cost/reportTemplates';
import type { Budget } from '../../domain/cost/types';
import { catalogueOf } from '../../shared/i18n';
import { sanitizeForWinAnsi, svgsToPdf } from './svgToPdf';

export interface BudgetPdfResult {
  bytes: Uint8Array;
  pageCount: number;
  itemCount: number;
  /** Distinct characters outside WinAnsi that had to be emitted as `?` in the PDF. */
  unencodableChars: string[];
  report: BudgetReportResult;
}

/** Scans SVG pages for characters that cannot be encoded in WinAnsi (would become `?` in PDF). */
export function findUnencodablePdfChars(svgPages: readonly string[]): string[] {
  const found = new Set<string>();
  const textRe = /<text\b[^>]*>([\s\S]*?)<\/text>/g;
  for (const svg of svgPages) {
    let m: RegExpExecArray | null;
    while ((m = textRe.exec(svg)) !== null) {
      const raw = m[1]
        .replace(/<[^>]+>/g, '')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      const { replaced } = sanitizeForWinAnsi(raw);
      for (const ch of replaced) found.add(ch);
    }
  }
  return [...found];
}

/** Generates a vector multi-page PDF 1.4 for any budget report using `svgToPdf.ts`. */
export function budgetReportToPdf(
  budget: Budget,
  amounts: BudgetAmounts,
  options: BudgetReportOptions
): BudgetPdfResult {
  const report = budgetReportToSvgPages(budget, amounts, options);
  const unencodable = new Set<string>();
  const customFooter = hasCustomFooter(options.template);
  const title = customFooter ? '' : (options.header?.project ?? budget.header.title ?? budget.root.code).trim();
  const datePart = options.header?.date ? `${options.header.date} - ` : '';
  const bytes = svgsToPdf(report.pages, {
    scale: 100,
    metresPerUnit: 0.1,
    paper: options.paper,
    orientation: options.orientation,
    title,
    footerLabel: customFooter ? '' : `${datePart}${options.paper} (${catalogueOf(options.locale).costTools.reports[options.orientation]})`,
    onUnencodableChars: (chars) => {
      for (const ch of chars) unencodable.add(ch);
    }
  });
  return {
    bytes,
    pageCount: report.pageCount,
    itemCount: report.itemCount,
    unencodableChars: [...unencodable],
    report
  };
}
