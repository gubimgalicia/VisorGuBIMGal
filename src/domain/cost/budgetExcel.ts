import { catalogueOf, en, es, gl, type I18nCatalogue } from '../../shared/i18n';
import {
  indexToColumnLetters,
  writeXlsxWorkbook,
  type XlsxCellInput,
  type XlsxWorkbookOptions,
  type XlsxWriteSheet
} from '../spreadsheet/xlsxWriter';
import type { BudgetAmounts } from './amounts';
import {
  computeReportTotals,
  selectReportChapters,
  type BudgetReportHeader
} from './budgetReport';
import { titleOf } from './budgetRows';
import { parseBc3Attachments, normalizedRefFileName } from './bc3Attachments';
import {
  evaluateCertification,
  originalId,
  type Certification,
  type CertificationItemRow
} from './certification';
import { linesOf } from './certifiedLines';
import { ordersOf, ordersTotals, tryOrder } from './changeOrders';
import { computeWasteSummary } from './wasteManagement';
import { computeCarbonSummary } from './carbonFootprint';
import { contractProblems, expectedTotal, paperTotals } from './contracts';
import { certifiedPeriods, deliveryProblems, invoiceProblems } from './invoices';
import { compareQuotes, papersOf, supplierName } from './purchases';
import { evaluateQualityPlan } from './qualityControl';
import { evaluateSafetyStudy, safetyLocaleFor } from './safetyHealth';
import { evaluateMaintenancePlan, maintenanceLocaleFor } from './maintenanceManual';
import { workResults } from './workResults';
import { CASH_LABEL, cashFlow, cashMonthKind, type PlanMonth } from './cashFlow';
import { booksOf } from './accounting';
import { attachmentsOf, totalAttachmentsCount } from './itemAttachments';
import { budgetMargins, costOf, kOf, marginOf } from './itemCosts';
import { leavesOf } from './costLinks';
import { lineValue, roundTo } from './measurement';
import { conceptOf, type Budget, type BudgetItem, type BudgetRates, type MeasurementLine } from './types';

export interface BudgetExcelOptions {
  locale: string;
  header?: BudgetReportHeader;
  /** Top-level chapter `BudgetItem.id`s to include. Omit or empty = all chapters. */
  chapterIds?: readonly string[];
  /** Optional active certification to include as a 4th sheet. */
  certification?: Certification | null;
  /** Optional previous certification for period deltas on the certification sheet. */
  previousCertification?: Certification | null;
  /** What the work costs the builder, and the margin. Not by default: this file often goes to the client. */
  includeCosts?: boolean;
  /** Include the Change Orders sheet when the budget has change orders (B1). Default true. */
  includeChangeOrders?: boolean;
  /** Include the Waste Management sheet when the budget has waste data (C2). Default true. */
  includeWaste?: boolean;
  /** Include the Carbon Footprint sheet when the budget has environmental factors (C3). Default true. */
  includeCarbon?: boolean;
  /** Include the Quality Control sheet when the budget has quality checks (C4). Default true. */
  includeQuality?: boolean;
  /** Include the Safety & Health sheet when the budget has S&S measures (C5). Default true. */
  includeSafety?: boolean;
  /** Include the Operation & Maintenance sheet when the budget has maintenance tasks (C6). Default true. */
  includeMaintenance?: boolean;
  /** Include internal Purchases/Contracts/Deliveries/Invoices sheets (B2/B3/B4). Default false (internal). */
  includePurchases?: boolean;
  /** Include internal Results, Cash Flow and Accounting sheets (B5/B6/B7). Default false (internal). */
  includeResults?: boolean;
  /** Optional monthly schedule plan (used by B6 Cash Flow Excel sheet). */
  planMonths?: readonly PlanMonth[] | null;
  /** Optional full certifications list (used for B4/B5/B6 checking). */
  certifications?: readonly Certification[];
  /** Include the Measurements sheet (default true). */
  includeMeasurements?: boolean;
}

export interface BudgetExcelBuild {
  sheets: XlsxWriteSheet[];
  options: XlsxWorkbookOptions;
}

type ReportDocStrings = I18nCatalogue['costTools']['reports']['doc'];

function docStringsFor(locale: string): ReportDocStrings {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.costTools.reports.doc;
  if (norm.startsWith('en')) return en.costTools.reports.doc;
  return es.costTools.reports.doc;
}

function quoteSheet(name: string): string {
  return `'${name.replaceAll("'", "''")}'`;
}

function numberFormatForDecimals(decimals: number, currency?: string): string {
  const d = Math.max(0, Math.min(6, Math.abs(decimals)));
  const frac = d > 0 ? `.${'0'.repeat(d)}` : '';
  const base = `#,##0${frac}`;
  const cur = (currency ?? '').trim().toUpperCase();
  if (!cur) return `${base};-${base}`;
  if (cur === 'EUR') return `${base} "€";-${base} "€"`;
  if (cur === 'USD') return `"$"${base};-"$"${base}`;
  if (cur === 'GBP') return `"£"${base};-"£"${base}`;
  return `${base} "${cur}";-${base} "${cur}"`;
}

/**
 * Compresses 1-based row numbers into contiguous Excel ranges and chunks them by 100 args
 * so `SUM(...)` never hits Excel's 255-argument limit even on huge budgets.
 */
export function buildSumFormula(col: string, rows: readonly number[], roundDecimals?: number): string {
  if (rows.length === 0) return '0';
  const sorted = [...rows].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const r = sorted[i];
    if (r === prev) continue;
    if (r === prev + 1) {
      prev = r;
    } else {
      ranges.push(start === prev ? `${col}${start}` : `${col}${start}:${col}${prev}`);
      start = r;
      prev = r;
    }
  }
  ranges.push(start === prev ? `${col}${start}` : `${col}${start}:${col}${prev}`);

  const chunks: string[] = [];
  const MAX_ARGS = 100;
  for (let i = 0; i < ranges.length; i += MAX_ARGS) {
    const slice = ranges.slice(i, i + MAX_ARGS);
    chunks.push(`SUM(${slice.join(',')})`);
  }
  const expr = chunks.join('+');
  return roundDecimals !== undefined ? `ROUND(${expr},${Math.abs(roundDecimals)})` : expr;
}

const PERCENT_MARK = /[%&]/;

/**
 * Finds the Excel rows of preceding sibling items that a percentage item applies to (mirrors `RunningSum.baseOf`).
 * Null when some of them is not in the workbook: a report of only some chapters.
 */
function percentTargetRows(
  siblings: readonly BudgetItem[],
  targetIndex: number,
  rowByItemId: ReadonlyMap<string, number>
): number[] | null {
  const target = siblings[targetIndex];
  const code = target.code;
  const namedRows: number[] = [];
  let missing = false;
  for (let i = 0; i < targetIndex; i++) {
    const sib = siblings[i];
    if (sib.percentCodes?.includes(code)) {
      const r = rowByItemId.get(sib.id);
      if (r !== undefined) namedRows.push(r);
      else missing = true;
    }
  }
  if (missing) return null;
  if (namedRows.length > 0) return namedRows;
  if (!PERCENT_MARK.test(code)) return [];
  const prefix = code.slice(0, code.search(PERCENT_MARK));
  const prefixRows: number[] = [];
  for (let i = 0; i < targetIndex; i++) {
    const sib = siblings[i];
    if (prefix === '' || sib.code.startsWith(prefix)) {
      const r = rowByItemId.get(sib.id);
      if (r !== undefined) prefixRows.push(r);
      else return null;
    }
  }
  return prefixRows;
}

/**
 * Translates a FIEBDC-3 measurement formula into Excel syntax. It must be one that `evaluateFormula` can
 * calculate. Null for what Excel does in another way, such as the angles in degrees.
 *
 * Excel puts the sign before the power (`-2^2` is 4 there, and -4 in a BC3), so every sign goes in brackets
 * with what it applies to; its `INT` rounds negative numbers down, where the format cuts the decimals.
 */
function translateBc3FormulaToExcel(formula: string, row: number, cols: [string, string, string, string]): string | null {
  const tokens = formula.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[A-Za-z]+\d*|[-+*/^(),]|\S/g) ?? [];
  let at = 0;
  let known = true;
  const chain = (next: () => string, ...marks: string[]): string => {
    let out = next();
    while (marks.includes(tokens[at])) out += tokens[at++] + next();
    return out;
  };
  const sum = (): string => chain(product, '+', '-');
  const product = (): string => chain(signed, '*', '/');
  const signed = (): string => {
    let minus = false;
    for (; tokens[at] === '-' || tokens[at] === '+'; at++) if (tokens[at] === '-') minus = !minus;
    const value = chain(exponent, '^');
    return minus ? `(-(${value}))` : value;
  };
  const exponent = (): string => {
    const sign = tokens[at] === '-' || tokens[at] === '+' ? tokens[at++] : '';
    return sign === '-' ? `(-${atom()})` : atom();
  };
  const atom = (): string => {
    const token = tokens[at++] ?? '';
    if (/^[\d.]/.test(token)) return token;
    if (token === '(') {
      const value = sum();
      at++;
      return `(${value})`;
    }
    const name = token.toUpperCase();
    if (tokens[at] === '(') {
      at++;
      const args = [sum()];
      while (tokens[at] === ',') {
        at++;
        args.push(sum());
      }
      at++;
      if (name === 'ABS' || name === 'SQRT') return `${name}(${args[0]})`;
      if (name === 'INT') return `TRUNC(${args[0]})`;
      if (name === 'ROUND') return `ROUND(${args[0]},ABS(${args[1]}))`;
      known = false;
      return '';
    }
    if (name === 'P') return '3.1415926';
    const col = cols['ABCD'.indexOf(name)];
    if (name.length !== 1 || col === undefined) {
      known = false;
      return '';
    }
    return `IF(${col}${row}="",0,${col}${row})`;
  };
  const out = sum();
  return known && at === tokens.length ? out : null;
}

function hasAnyFactor(chapters: readonly BudgetItem[]): boolean {
  const stack = [...chapters];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.chapter) {
      for (const ch of node.children) stack.push(ch);
    } else if (node.factor !== undefined && node.factor !== 1) {
      return true;
    }
  }
  return false;
}

function measurementLineFormula(
  ml: MeasurementLine,
  excelRow: number,
  lineQtyDec: number
): string | null {
  if (ml.kind === 'normal') {
    const d = Math.abs(lineQtyDec);
    return `IF(COUNT(D${excelRow}:G${excelRow})=0,0,ROUND(IF(D${excelRow}="",1,D${excelRow})*IF(E${excelRow}="",1,E${excelRow})*IF(F${excelRow}="",1,F${excelRow})*IF(G${excelRow}="",1,G${excelRow}),${d}))`;
  }
  // One that cannot be calculated counts as zero, and Excel would refuse the whole file for it.
  if (ml.kind === 'formula' && ml.formula && lineValue(ml) !== null) {
    const xl = translateBc3FormulaToExcel(ml.formula, excelRow, ['D', 'E', 'F', 'G']);
    if (xl) return `ROUND(${xl},${Math.abs(lineQtyDec)})`;
  }
  return null;
}

/**
 * Builds structured, formula-driven Excel sheets for Summary, Budget, Measurements, and (optionally)
 * Certification so editing any measurement, quantity, factor, or certified figure recalculates totals.
 */
export function buildBudgetExcelSheets(
  budget: Budget,
  amounts: BudgetAmounts,
  options: BudgetExcelOptions
): BudgetExcelBuild {
  const doc = docStringsFor(options.locale);
  const selectedChapters = selectReportChapters(budget, options.chapterIds);
  const totals = computeReportTotals(budget, amounts, selectedChapters);
  const amtDec = Math.abs(budget.decimals.amount);
  const qtyDec = Math.abs(budget.decimals.quantity);
  const lineQtyDec = Math.abs(budget.decimals.lineQuantity);
  const includeMeasurements = options.includeMeasurements !== false;
  const withFactor = hasAnyFactor(selectedChapters);

  const summarySheetName = doc.sheetSummary;
  const budgetSheetName = doc.sheetBudget;
  const measSheetName = doc.sheetMeasurements;
  const certSheetName = doc.sheetCertification;

  const projectTitle =
    (options.header?.project ?? '').trim() ||
    budget.header.title ||
    titleOf(budget, budget.root.concept) ||
    budget.root.code;

  // --- 1. MEASUREMENTS SHEET ------------------------------------------------
  const measRows: XlsxCellInput[][] = [];
  const measTotalRowByItemId = new Map<string, number>();

  if (includeMeasurements) {
    // Row 1 is headers; data starts at row 2.
    const emitMeasNode = (node: BudgetItem) => {
      if (node.chapter) {
        measRows.push([
          { value: node.code, style: 'chapter' },
          { value: '', style: 'chapter' },
          { value: titleOf(budget, node.concept) || node.code, style: 'chapter' },
          { value: '', style: 'chapter' },
          { value: '', style: 'chapter' },
          { value: '', style: 'chapter' },
          { value: '', style: 'chapter' },
          { value: '', style: 'chapter' },
          { value: '', style: 'chapter' }
        ]);
        for (const ch of node.children) emitMeasNode(ch);
        return;
      }

      if (node.lines.length === 0) return;

      const concept = conceptOf(budget, node.concept);
      measRows.push([
        { value: node.code, style: 'subtotal' },
        { value: concept?.unit ?? '', style: 'subtotal' },
        { value: titleOf(budget, node.concept) || node.code, style: 'subtotal' },
        { value: '', style: 'subtotal' },
        { value: '', style: 'subtotal' },
        { value: '', style: 'subtotal' },
        { value: '', style: 'subtotal' },
        { value: '', style: 'subtotal' },
        { value: '', style: 'subtotal' }
      ]);

      const normalRows: number[] = [];
      let partialStartIdx = 0;
      let partialAcc = 0;
      let cumAcc = 0;

      for (const ml of node.lines) {
        const excelRow = measRows.length + 2;
        if (ml.kind === 'partial') {
          const sliceRows = normalRows.slice(partialStartIdx);
          const val = roundTo(partialAcc, lineQtyDec);
          measRows.push([
            '',
            '',
            { value: ml.comment || doc.subtotalLine, style: 'muted' },
            '',
            '',
            '',
            '',
            { formula: buildSumFormula('H', sliceRows, lineQtyDec), value: val, style: 'subtotal' },
            ''
          ]);
          partialStartIdx = normalRows.length;
          partialAcc = 0;
          continue;
        }
        if (ml.kind === 'cumulative') {
          const val = roundTo(cumAcc, lineQtyDec);
          measRows.push([
            '',
            '',
            { value: ml.comment || doc.cumulativeLine, style: 'muted' },
            '',
            '',
            '',
            '',
            { formula: buildSumFormula('H', normalRows, lineQtyDec), value: val, style: 'subtotal' },
            ''
          ]);
          continue;
        }

        const rawVal = lineValue(ml);
        const val = rawVal === null ? 0 : roundTo(rawVal, lineQtyDec);
        const formula = measurementLineFormula(ml, excelRow, lineQtyDec);
        partialAcc += val;
        cumAcc += val;
        normalRows.push(excelRow);

        const comment =
          ml.kind === 'formula' && ml.formula
            ? ml.comment
              ? `${ml.comment} (${ml.formula})`
              : ml.formula
            : ml.comment;
        measRows.push([
          '',
          '',
          comment,
          ml.dims[0] !== null ? { value: ml.dims[0], style: 'number' } : '',
          ml.dims[1] !== null ? { value: ml.dims[1], style: 'number' } : '',
          ml.dims[2] !== null ? { value: ml.dims[2], style: 'number' } : '',
          ml.dims[3] !== null ? { value: ml.dims[3], style: 'number' } : '',
          formula ? { formula, value: val, style: 'quantity' } : { value: val, style: 'quantity' },
          ''
        ]);
      }

      const expectedMeasured = node.measured ?? node.quantity;
      const sumLines = roundTo(cumAcc, qtyDec);
      const totalExcelRow = measRows.length + 2;
      const matchesLines =
        normalRows.length > 0 &&
        roundTo(expectedMeasured, 8) === expectedMeasured &&
        Math.abs(sumLines - expectedMeasured) <= 2 * 10 ** -qtyDec + 1e-9;

      // The file may round its lines in another way, or write more decimals than it says: that difference
      // stays, or the money would not be the same.
      const dec = roundTo(expectedMeasured, qtyDec) === expectedMeasured ? qtyDec : 8;
      const gap = roundTo(expectedMeasured - sumLines, dec);
      const lineSum = buildSumFormula('H', normalRows, qtyDec);
      const sumOfLines = gap === 0 ? lineSum : `ROUND(${lineSum}${gap > 0 ? '+' : '-'}${Math.abs(gap).toFixed(dec)},${dec})`;

      measRows.push([
        '',
        '',
        { value: `${doc.itemTotal} (${node.code})`, style: 'subtotal' },
        '',
        '',
        '',
        '',
        '',
        matchesLines
          ? { formula: sumOfLines, value: expectedMeasured, style: 'quantity' }
          : { value: expectedMeasured, style: 'quantity' }
      ]);
      if (matchesLines) {
        measTotalRowByItemId.set(node.id, totalExcelRow);
      }
    };

    for (const ch of selectedChapters) emitMeasNode(ch);
  }

  // --- 2. BUDGET SHEET ------------------------------------------------------
  // Columns:
  // without factor: A Code | B Unit | C Description | D Quantity | E Price | F Amount | G % PEM
  // with factor:    A Code | B Unit | C Description | D Measured | E Factor | F Quantity | G Price | H Amount | I % PEM
  const colMeasured = withFactor ? 'D' : '';
  const colFactor = withFactor ? 'E' : '';
  const colQty = withFactor ? 'F' : 'D';
  const colPrice = withFactor ? 'G' : 'E';
  const colAmt = withFactor ? 'H' : 'F';
  const colPct = withFactor ? 'I' : 'G';
  const budgetColCount = withFactor ? 9 : 7;

  const budgetHeaders = withFactor
    ? [doc.colCode, doc.colUnit, doc.colDescription, doc.colMeasured, doc.colFactor, doc.colQuantity, doc.colPrice, doc.colAmount, doc.colShare]
    : [doc.colCode, doc.colUnit, doc.colDescription, doc.colQuantity, doc.colPrice, doc.colAmount, doc.colShare];

  const budgetRows: XlsxCellInput[][] = [];
  const budgetRowByItemId = new Map<string, number>();
  const chapterAmountPatchTargets: Array<{ rowIdx: number; childRows: number[]; amount: number }> = [];
  const topChapterBudgetRows: Array<{ chapter: BudgetItem; excelRow: number; amount: number }> = [];
  const pctSharePatchRows: Array<{ rowIdx: number; excelRow: number; amount: number; isChapter: boolean }> = [];

  const emitBudgetNode = (node: BudgetItem, siblings: readonly BudgetItem[], indexInSiblings: number, depth: number): number => {
    const rowIdx = budgetRows.length;
    const excelRow = rowIdx + 2; // row 1 is headers
    budgetRowByItemId.set(node.id, excelRow);

    if (node.chapter) {
      const chAmt = amounts.items.get(node.id)?.amount ?? 0;
      const chTitle = `${'  '.repeat(Math.min(depth, 4))}${titleOf(budget, node.concept) || node.code}`;
      const row: XlsxCellInput[] = new Array<XlsxCellInput>(budgetColCount).fill({ value: '', style: 'chapter' });
      row[0] = { value: node.code, style: 'chapter' };
      row[2] = { value: chTitle, style: 'chapter' };
      row[budgetColCount - 2] = { value: chAmt, style: 'chapterMoney' };
      row[budgetColCount - 1] = { value: totals.pem !== 0 ? chAmt / totals.pem : 0, style: 'chapterPercent' };
      budgetRows.push(row);

      const childRows: number[] = [];
      for (let i = 0; i < node.children.length; i++) {
        childRows.push(emitBudgetNode(node.children[i], node.children, i, depth + 1));
      }
      chapterAmountPatchTargets.push({ rowIdx, childRows, amount: chAmt });
      pctSharePatchRows.push({ rowIdx, excelRow, amount: chAmt, isChapter: true });
      if (depth === 0) {
        topChapterBudgetRows.push({ chapter: node, excelRow, amount: chAmt });
      }
      return excelRow;
    }

    const concept = conceptOf(budget, node.concept);
    const isPercent = amounts.percentItems.has(node.id);
    const itemAmt = amounts.items.get(node.id) ?? { price: 0, amount: 0 };
    const measRow = measTotalRowByItemId.get(node.id);
    const measRef = measRow !== undefined ? `${quoteSheet(measSheetName)}!I${measRow}` : null;

    const targets = isPercent ? percentTargetRows(siblings, indexInSiblings, budgetRowByItemId) : [];
    const priceCell: XlsxCellInput = isPercent
      ? {
          ...(targets ? { formula: buildSumFormula(colAmt, targets, amtDec) } : {}),
          value: itemAmt.price,
          style: 'money'
        }
      : { value: itemAmt.price, style: 'price' };

    const amountCell: XlsxCellInput = {
      formula: `ROUND(${colQty}${excelRow}*${colPrice}${excelRow},${amtDec})`,
      value: itemAmt.amount,
      style: 'money'
    };

    const pctCell: XlsxCellInput = {
      value: totals.pem !== 0 ? itemAmt.amount / totals.pem : 0,
      style: 'percent'
    };

    if (withFactor) {
      const measuredVal = node.measured ?? node.quantity;
      const factorVal = node.factor ?? 1;
      const measuredCell: XlsxCellInput = isPercent
        ? ''
        : measRef
          ? { formula: measRef, value: measuredVal, style: 'quantity' }
          : { value: measuredVal, style: 'quantity' };
      const factorCell: XlsxCellInput = isPercent ? '' : { value: factorVal, style: 'number' };
      const qtyCell: XlsxCellInput = isPercent
        ? { value: node.quantity, style: 'percent' }
        : {
            ...(roundTo(measuredVal * factorVal, qtyDec) === node.quantity
              ? { formula: `ROUND(${colMeasured}${excelRow}*${colFactor}${excelRow},${qtyDec})` }
              : {}),
            value: node.quantity,
            style: 'quantity'
          };
      budgetRows.push([
        node.code,
        concept?.unit ?? '',
        titleOf(budget, node.concept) || node.code,
        measuredCell,
        factorCell,
        qtyCell,
        priceCell,
        amountCell,
        pctCell
      ]);
    } else {
      const qtyCell: XlsxCellInput = isPercent
        ? { value: node.quantity, style: 'percent' }
        : measRef
          ? { formula: measRef, value: node.quantity, style: 'quantity' }
          : { value: node.quantity, style: 'quantity' };
      budgetRows.push([
        node.code,
        concept?.unit ?? '',
        titleOf(budget, node.concept) || node.code,
        qtyCell,
        priceCell,
        amountCell,
        pctCell
      ]);
    }

    pctSharePatchRows.push({ rowIdx, excelRow, amount: itemAmt.amount, isChapter: false });
    if (depth === 0) {
      topChapterBudgetRows.push({ chapter: node, excelRow, amount: itemAmt.amount });
    }
    return excelRow;
  };

  for (let i = 0; i < selectedChapters.length; i++) {
    emitBudgetNode(selectedChapters[i], budget.root.children, budget.root.children.indexOf(selectedChapters[i]), 0);
  }

  // Patch chapter subtotal formulas now that all children have row indices.
  for (const target of chapterAmountPatchTargets) {
    budgetRows[target.rowIdx][budgetColCount - 2] = {
      formula: buildSumFormula(colAmt, target.childRows, amtDec),
      value: target.amount,
      style: 'chapterMoney'
    };
  }

  // Blank separator + PEM / Overheads / Profit / PEC / Discount / VAT / Total block
  budgetRows.push([]);
  const pushBudgetTotalRow = (
    label: string,
    rateFraction: number | null,
    formula: string,
    value: number,
    style: 'subtotal' | 'total'
  ): number => {
    const excelRow = budgetRows.length + 2;
    const row: XlsxCellInput[] = new Array<XlsxCellInput>(budgetColCount).fill('');
    row[2] = { value: label, style };
    if (rateFraction !== null) {
      row[budgetColCount - 3] = { value: rateFraction, style: 'percent' };
    }
    row[budgetColCount - 2] = { formula, value, style: style === 'total' ? 'totalMoney' : 'subtotalMoney' };
    budgetRows.push(row);
    return excelRow;
  };

  const pemRow = pushBudgetTotalRow(
    doc.pem,
    null,
    buildSumFormula(colAmt, topChapterBudgetRows.map((c) => c.excelRow), amtDec),
    totals.pem,
    'subtotal'
  );

  // Patch % PEM column on all budget rows to reference $colAmt$pemRow.
  const pemAbsRef = `$${colAmt}$${pemRow}`;
  for (const p of pctSharePatchRows) {
    budgetRows[p.rowIdx][budgetColCount - 1] = {
      formula: `IF(${pemAbsRef}=0,0,${colAmt}${p.excelRow}/${pemAbsRef})`,
      value: totals.pem !== 0 ? p.amount / totals.pem : 0,
      style: p.isChapter ? 'chapterPercent' : 'percent'
    };
  }

  const rateCol = indexToColumnLetters(budgetColCount - 3);
  const pecParts = [`${colAmt}${pemRow}`];

  if (totals.overhead !== 0 || budget.rates.overhead !== 0) {
    const r = pushBudgetTotalRow(
      doc.overhead.replace('{rate}', String(budget.rates.overhead)),
      budget.rates.overhead / 100,
      `ROUND(${colAmt}${pemRow}*${rateCol}${budgetRows.length + 2},${amtDec})`,
      totals.overhead,
      'subtotal'
    );
    pecParts.push(`${colAmt}${r}`);
  }
  if (totals.profit !== 0 || budget.rates.profit !== 0) {
    const r = pushBudgetTotalRow(
      doc.profit.replace('{rate}', String(budget.rates.profit)),
      budget.rates.profit / 100,
      `ROUND(${colAmt}${pemRow}*${rateCol}${budgetRows.length + 2},${amtDec})`,
      totals.profit,
      'subtotal'
    );
    pecParts.push(`${colAmt}${r}`);
  }

  const pecRow =
    pecParts.length > 1
      ? pushBudgetTotalRow(doc.pec, null, `ROUND(${pecParts.join('+')},${amtDec})`, totals.pec, 'subtotal')
      : pemRow;

  let taxBaseRow = pecRow;
  if (totals.discount !== 0 || budget.rates.discount !== 0) {
    const discRow = pushBudgetTotalRow(
      doc.discount.replace('{rate}', String(budget.rates.discount)),
      budget.rates.discount / 100,
      `ROUND(${colAmt}${pecRow}*${rateCol}${budgetRows.length + 2},${amtDec})`,
      totals.discount,
      'subtotal'
    );
    taxBaseRow = pushBudgetTotalRow(
      doc.netAfterDiscount,
      null,
      `ROUND(${colAmt}${pecRow}-${colAmt}${discRow},${amtDec})`,
      totals.net,
      'subtotal'
    );
  }

  let vatRow: number | null = null;
  if (totals.vat !== 0 || budget.rates.vat !== 0) {
    vatRow = pushBudgetTotalRow(
      doc.vat.replace('{rate}', String(budget.rates.vat)),
      budget.rates.vat / 100,
      `ROUND(${colAmt}${taxBaseRow}*${rateCol}${budgetRows.length + 2},${amtDec})`,
      totals.vat,
      'subtotal'
    );
  }

  pushBudgetTotalRow(
    doc.grandTotal,
    null,
    vatRow !== null ? `ROUND(${colAmt}${taxBaseRow}+${colAmt}${vatRow},${amtDec})` : `${colAmt}${taxBaseRow}`,
    totals.total,
    'total'
  );

  // --- 3. SUMMARY SHEET -----------------------------------------------------
  const summaryRows: XlsxCellInput[][] = [];
  const metaParts: string[] = [];
  if (options.header?.author) metaParts.push(doc.authorPrefix.replace('{author}', options.header.author));
  if (options.header?.date) metaParts.push(doc.datePrefix.replace('{date}', options.header.date));

  summaryRows.push([{ value: projectTitle, style: 'title' }]);
  if (metaParts.length > 0) summaryRows.push([{ value: metaParts.join('  |  '), style: 'muted' }]);
  summaryRows.push([]);
  summaryRows.push([
    { value: doc.colCode, style: 'header' },
    { value: doc.colDescription, style: 'header' },
    { value: doc.rateCol, style: 'header' },
    { value: doc.colAmount, style: 'header' },
    { value: doc.colShare, style: 'header' }
  ]);

  const sumChapterExcelRows: number[] = [];
  const sumShareTargets: Array<{ rowIdx: number; excelRow: number; amount: number }> = [];
  const quotedBudget = quoteSheet(budgetSheetName);

  for (const ch of topChapterBudgetRows) {
    const rowIdx = summaryRows.length;
    const excelRow = rowIdx + 1; // summary has headers=[] so row index 0 -> excel row 1
    sumChapterExcelRows.push(excelRow);
    sumShareTargets.push({ rowIdx, excelRow, amount: ch.amount });
    summaryRows.push([
      ch.chapter.code,
      titleOf(budget, ch.chapter.concept) || ch.chapter.code,
      '',
      { formula: `${quotedBudget}!${colAmt}${ch.excelRow}`, value: ch.amount, style: 'money' },
      { value: totals.pem !== 0 ? ch.amount / totals.pem : 0, style: 'percent' }
    ]);
  }

  summaryRows.push([]);
  const pushSummaryTotal = (
    label: string,
    rateFraction: number | null,
    formula: string,
    value: number,
    style: 'subtotal' | 'total'
  ): number => {
    const excelRow = summaryRows.length + 1;
    summaryRows.push([
      { value: '', style },
      { value: label, style },
      rateFraction !== null ? { value: rateFraction, style: 'percent' } : { value: '', style },
      { formula, value, style: style === 'total' ? 'totalMoney' : 'subtotalMoney' },
      { value: '', style }
    ]);
    return excelRow;
  };

  const sumPemRow = pushSummaryTotal(
    doc.pem,
    null,
    buildSumFormula('D', sumChapterExcelRows, amtDec),
    totals.pem,
    'subtotal'
  );

  for (const t of sumShareTargets) {
    summaryRows[t.rowIdx][4] = {
      formula: `IF($D$${sumPemRow}=0,0,D${t.excelRow}/$D$${sumPemRow})`,
      value: totals.pem !== 0 ? t.amount / totals.pem : 0,
      style: 'percent'
    };
  }

  const sumPecParts = [`D${sumPemRow}`];
  if (totals.overhead !== 0 || budget.rates.overhead !== 0) {
    const r = summaryRows.length + 1;
    pushSummaryTotal(
      doc.overhead.replace('{rate}', String(budget.rates.overhead)),
      budget.rates.overhead / 100,
      `ROUND(D${sumPemRow}*C${r},${amtDec})`,
      totals.overhead,
      'subtotal'
    );
    sumPecParts.push(`D${r}`);
  }
  if (totals.profit !== 0 || budget.rates.profit !== 0) {
    const r = summaryRows.length + 1;
    pushSummaryTotal(
      doc.profit.replace('{rate}', String(budget.rates.profit)),
      budget.rates.profit / 100,
      `ROUND(D${sumPemRow}*C${r},${amtDec})`,
      totals.profit,
      'subtotal'
    );
    sumPecParts.push(`D${r}`);
  }
  const sumPecRow =
    sumPecParts.length > 1
      ? pushSummaryTotal(doc.pec, null, `ROUND(${sumPecParts.join('+')},${amtDec})`, totals.pec, 'subtotal')
      : sumPemRow;

  let sumBaseRow = sumPecRow;
  if (totals.discount !== 0 || budget.rates.discount !== 0) {
    const dr = summaryRows.length + 1;
    pushSummaryTotal(
      doc.discount.replace('{rate}', String(budget.rates.discount)),
      budget.rates.discount / 100,
      `ROUND(D${sumPecRow}*C${dr},${amtDec})`,
      totals.discount,
      'subtotal'
    );
    sumBaseRow = pushSummaryTotal(
      doc.netAfterDiscount,
      null,
      `ROUND(D${sumPecRow}-D${dr},${amtDec})`,
      totals.net,
      'subtotal'
    );
  }
  let sumVatRow: number | null = null;
  if (totals.vat !== 0 || budget.rates.vat !== 0) {
    const vr = summaryRows.length + 1;
    sumVatRow = pushSummaryTotal(
      doc.vat.replace('{rate}', String(budget.rates.vat)),
      budget.rates.vat / 100,
      `ROUND(D${sumBaseRow}*C${vr},${amtDec})`,
      totals.vat,
      'subtotal'
    );
  }
  pushSummaryTotal(
    doc.grandTotal,
    null,
    sumVatRow !== null ? `ROUND(D${sumBaseRow}+D${sumVatRow},${amtDec})` : `D${sumBaseRow}`,
    totals.total,
    'total'
  );

  // --- 4. CERTIFICATION SHEET (OPTIONAL) ------------------------------------
  const sheets: XlsxWriteSheet[] = [
    {
      name: summarySheetName,
      headers: [],
      rows: summaryRows,
      colWidths: [14, 48, 12, 18, 12],
      merges: ['A1:E1']
    },
    {
      name: budgetSheetName,
      headers: budgetHeaders,
      rows: budgetRows,
      colWidths: withFactor ? [14, 8, 44, 14, 10, 14, 14, 16, 10] : [14, 8, 46, 14, 14, 16, 10],
      freezeRow: 1
    }
  ];

  if (includeMeasurements) {
    sheets.push({
      name: measSheetName,
      headers: [
        doc.colCode,
        doc.colUnit,
        doc.colComment,
        doc.colUnits,
        doc.colLength,
        doc.colWidth,
        doc.colHeight,
        doc.colPartial,
        doc.colMeasured
      ],
      rows: measRows,
      colWidths: [14, 8, 42, 11, 11, 11, 11, 14, 15],
      freezeRow: 1
    });
  }

  if (options.certification) {
    const cert = options.certification;
    const certSummary = evaluateCertification(budget, amounts, cert, options.previousCertification);
    const certRowById = new Map<string, CertificationItemRow>(certSummary.rows.map((r) => [r.itemId, r]));

    // Columns:
    // A Code | B Unit | C Description | D BudgetQty | E UnitPrice | F BudgetAmt
    // G PrevQty | H PrevAmt | I CumQty | J CumAmt | K PeriodQty | L PeriodAmt | M %
    const certHeaders = [
      doc.colCode,
      doc.colUnit,
      doc.colDescription,
      doc.colBudgetQty,
      doc.colPrice,
      doc.colAmount,
      doc.colPrevQty,
      doc.colPrevAmt,
      doc.colCumQty,
      doc.colCumAmt,
      doc.colPeriodQty,
      doc.colPeriodAmt,
      doc.colPct
    ];
    const certRows: XlsxCellInput[][] = [];
    const certExcelRowByItemId = new Map<string, number>();
    const certChapterPatches: Array<{ rowIdx: number; childRows: number[]; bAmt: number; pAmt: number; cAmt: number; perAmt: number }> = [];
    const certTopChapters: Array<{ excelRow: number; bAmt: number; pAmt: number; cAmt: number; perAmt: number }> = [];

    const emitCertNode = (
      node: BudgetItem,
      siblings: readonly BudgetItem[],
      indexInSiblings: number,
      depth: number
    ): { excelRow: number; bAmt: number; pAmt: number; cAmt: number; perAmt: number } => {
      const rowIdx = certRows.length;
      const excelRow = rowIdx + 2;
      certExcelRowByItemId.set(node.id, excelRow);

      if (node.chapter) {
        const chTitle = `${'  '.repeat(Math.min(depth, 4))}${titleOf(budget, node.concept) || node.code}`;
        const blank: XlsxCellInput[] = new Array<XlsxCellInput>(13).fill({ value: '', style: 'chapter' });
        blank[0] = { value: node.code, style: 'chapter' };
        blank[2] = { value: chTitle, style: 'chapter' };
        certRows.push(blank);

        const childRows: number[] = [];
        let bSum = 0;
        let pSum = 0;
        let cSum = 0;
        let perSum = 0;
        for (let i = 0; i < node.children.length; i++) {
          const res = emitCertNode(node.children[i], node.children, i, depth + 1);
          childRows.push(res.excelRow);
          bSum += res.bAmt;
          pSum += res.pAmt;
          cSum += res.cAmt;
          perSum += res.perAmt;
        }
        const bAmt = roundTo(bSum, amtDec);
        const pAmt = roundTo(pSum, amtDec);
        const cAmt = roundTo(cSum, amtDec);
        const perAmt = roundTo(perSum, amtDec);
        certChapterPatches.push({ rowIdx, childRows, bAmt, pAmt, cAmt, perAmt });
        if (depth === 0) certTopChapters.push({ excelRow, bAmt, pAmt, cAmt, perAmt });
        return { excelRow, bAmt, pAmt, cAmt, perAmt };
      }

      const cr = certRowById.get(node.id);
      const isPercent = amounts.percentItems.has(node.id);
      const bRow = budgetRowByItemId.get(node.id);
      const bQty = cr?.budgetQuantity ?? node.quantity;
      const bPrice = amounts.items.get(node.id)?.price ?? 0;
      const bAmt = cr?.budgetAmount ?? (amounts.items.get(node.id)?.amount ?? 0);
      const prevQty = cr?.previousQuantity ?? 0;
      const prevAmt = cr?.previousAmount ?? 0;
      const cumQty = cr?.cumulativeQuantity ?? 0;
      const cumAmt = cr?.cumulativeAmount ?? 0;
      const perQty = cr?.periodQuantity ?? 0;
      const perAmt = cr?.periodAmount ?? 0;
      const frac = cr?.fraction ?? 0;

      const targetRows = isPercent ? percentTargetRows(siblings, indexInSiblings, certExcelRowByItemId) : [];

      const budgetQtyCell: XlsxCellInput = bRow !== undefined
        ? { formula: `${quotedBudget}!${colQty}${bRow}`, value: bQty, style: isPercent ? 'percent' : 'quantity' }
        : { value: bQty, style: isPercent ? 'percent' : 'quantity' };

      const unitPriceCell: XlsxCellInput = isPercent
        ? { ...(targetRows ? { formula: buildSumFormula('F', targetRows, amtDec) } : {}), value: bPrice, style: 'money' }
        : bRow !== undefined
          ? { formula: `${quotedBudget}!${colPrice}${bRow}`, value: bPrice, style: 'price' }
          : { value: bPrice, style: 'price' };

      const budgetAmtCell: XlsxCellInput = {
        formula: `ROUND(D${excelRow}*E${excelRow},${amtDec})`,
        value: bAmt,
        style: 'money'
      };

      // What is closed has the prices of that day, and column E those of now.
      const prevAmtFormula = options.previousCertification?.closed ? null : isPercent
        ? targetRows && `ROUND(${buildSumFormula('H', targetRows, amtDec)}*G${excelRow},${amtDec})`
        : `ROUND(G${excelRow}*E${excelRow},${amtDec})`;

      const cumAmtFormula = cert.closed ? null : isPercent
        ? targetRows && `ROUND(${buildSumFormula('J', targetRows, amtDec)}*I${excelRow},${amtDec})`
        : `ROUND(I${excelRow}*E${excelRow},${amtDec})`;

      const pctFormula = isPercent
        ? `IF(F${excelRow}=0,0,J${excelRow}/F${excelRow})`
        : `IF(D${excelRow}=0,0,I${excelRow}/D${excelRow})`;

      certRows.push([
        node.code,
        conceptOf(budget, node.concept)?.unit ?? '',
        titleOf(budget, node.concept) || node.code,
        budgetQtyCell,
        unitPriceCell,
        budgetAmtCell,
        { value: prevQty, style: isPercent ? 'percent' : 'quantity' },
        { formula: prevAmtFormula ?? undefined, value: prevAmt, style: 'money' },
        { value: cumQty, style: isPercent ? 'percent' : 'quantity' },
        { formula: cumAmtFormula ?? undefined, value: cumAmt, style: 'money' },
        { formula: `ROUND(I${excelRow}-G${excelRow},${qtyDec})`, value: perQty, style: isPercent ? 'percent' : 'quantity' },
        { formula: `ROUND(J${excelRow}-H${excelRow},${amtDec})`, value: perAmt, style: 'money' },
        { formula: pctFormula, value: frac, style: 'percent' }
      ]);

      if (depth === 0) {
        certTopChapters.push({ excelRow, bAmt, pAmt: prevAmt, cAmt: cumAmt, perAmt });
      }
      return { excelRow, bAmt, pAmt: prevAmt, cAmt: cumAmt, perAmt };
    };

    for (let i = 0; i < selectedChapters.length; i++) {
      emitCertNode(selectedChapters[i], budget.root.children, budget.root.children.indexOf(selectedChapters[i]), 0);
    }

    // What was closed of items that are no longer in the budget, as one more chapter.
    const inside = new Set(selectedChapters.map((c) => c.id));
    const wholeWork = selectedChapters.length === budget.root.children.length;
    const gone = certSummary.rows.filter((r) => r.gone && (wholeWork || inside.has(originalId(r.itemId).split('/')[0])));
    if (gone.length > 0) {
      const blank: XlsxCellInput[] = new Array<XlsxCellInput>(13).fill({ value: '', style: 'chapter' });
      blank[2] = { value: doc.goneItems, style: 'chapter' };
      const rowIdx = certRows.push(blank) - 1;
      const childRows: number[] = [];
      for (const r of gone) {
        const n = certRows.length + 2;
        childRows.push(n);
        const quantity = (value: number): XlsxCellInput => ({ value, style: 'quantity' });
        const money = (value: number): XlsxCellInput => ({ value, style: 'money' });
        certRows.push([
          r.code, r.unit, r.summary, quantity(0), { value: r.unitPrice, style: 'price' }, money(0),
          quantity(r.previousQuantity), money(r.previousAmount), quantity(r.cumulativeQuantity), money(r.cumulativeAmount),
          { formula: `ROUND(I${n}-G${n},${qtyDec})`, value: r.periodQuantity, style: 'quantity' },
          { formula: `ROUND(J${n}-H${n},${amtDec})`, value: r.periodAmount, style: 'money' },
          { value: 0, style: 'percent' }
        ]);
      }
      const sum = (key: 'previousAmount' | 'cumulativeAmount' | 'periodAmount') => roundTo(gone.reduce((s, r) => s + r[key], 0), amtDec);
      const all = { bAmt: 0, pAmt: sum('previousAmount'), cAmt: sum('cumulativeAmount'), perAmt: sum('periodAmount') };
      certChapterPatches.push({ rowIdx, childRows, ...all });
      certTopChapters.push({ excelRow: rowIdx + 2, ...all });
    }

    for (const p of certChapterPatches) {
      const r = certRows[p.rowIdx];
      r[5] = { formula: buildSumFormula('F', p.childRows, amtDec), value: p.bAmt, style: 'chapterMoney' };
      r[7] = { formula: buildSumFormula('H', p.childRows, amtDec), value: p.pAmt, style: 'chapterMoney' };
      r[9] = { formula: buildSumFormula('J', p.childRows, amtDec), value: p.cAmt, style: 'chapterMoney' };
      r[11] = { formula: buildSumFormula('L', p.childRows, amtDec), value: p.perAmt, style: 'chapterMoney' };
      const chExcelRow = p.rowIdx + 2;
      r[12] = {
        formula: `IF(F${chExcelRow}=0,0,J${chExcelRow}/F${chExcelRow})`,
        value: p.bAmt !== 0 ? p.cAmt / p.bAmt : 0,
        style: 'chapterPercent'
      };
    }

    // Certification summary totals block (Budget / Previous / Cumulative / Period)
    certRows.push([]);
    const topRows = certTopChapters.map((c) => c.excelRow);
    const isFull = selectedChapters.length === budget.root.children.length;
    const prevPemVal = isFull ? certSummary.previousPem : roundTo(certTopChapters.reduce((s, c) => s + c.pAmt, 0), amtDec);
    const cumPemVal = isFull ? certSummary.cumulativePem : roundTo(certTopChapters.reduce((s, c) => s + c.cAmt, 0), amtDec);
    const perPemVal = isFull ? certSummary.periodPem : roundTo(cumPemVal - prevPemVal, amtDec);

    const applyRates = (pem: number, rates: BudgetRates) => {
      const part = (amount: number, pct: number) => roundTo((amount * pct) / 100, amtDec);
      const ov = part(pem, rates.overhead);
      const pr = part(pem, rates.profit);
      const pec = roundTo(pem + ov + pr, amtDec);
      const disc = part(pec, rates.discount);
      const net = roundTo(pec - disc, amtDec);
      const vat = part(net, rates.vat);
      return { pem, ov, pr, pec, disc, net, vat, total: roundTo(net + vat, amtDec) };
    };
    const { previous: ratesThen, cumulative: ratesNow } = certSummary.rates;
    const rB = applyRates(totals.pem, budget.rates);
    const rP = applyRates(prevPemVal, ratesThen);
    const rC = applyRates(cumPemVal, ratesNow);
    const applied = (key: keyof BudgetRates) => [budget.rates, ratesThen, ratesNow].some((rates) => rates[key] !== 0);
    /** Column D has the rate of the budget: what was closed with another one has no formula. */
    const ofRate = (key: keyof BudgetRates, rates: BudgetRates, formula: string) => (rates[key] === budget.rates[key] ? formula : undefined);

    const pushCertTotal = (
      label: string,
      rateFraction: number | null,
      fF: string,
      vF: number,
      fH: string | undefined,
      vH: number,
      fJ: string | undefined,
      vJ: number,
      style: 'subtotal' | 'total'
    ): number => {
      const r = certRows.length + 2;
      const mStyle = style === 'total' ? 'totalMoney' : 'subtotalMoney';
      const pStyle = style === 'total' ? 'totalPercent' : 'percent';
      const vL = roundTo(vJ - vH, amtDec);
      certRows.push([
        '',
        '',
        { value: label, style },
        rateFraction !== null ? { value: rateFraction, style: 'percent' } : '',
        '',
        { formula: fF, value: vF, style: mStyle },
        '',
        { formula: fH, value: vH, style: mStyle },
        '',
        { formula: fJ, value: vJ, style: mStyle },
        '',
        { formula: `ROUND(J${r}-H${r},${amtDec})`, value: vL, style: mStyle },
        { formula: `IF(F${r}=0,0,J${r}/F${r})`, value: vF !== 0 ? vJ / vF : 0, style: pStyle }
      ]);
      return r;
    };

    const cPemRow = pushCertTotal(
      doc.pem,
      null,
      buildSumFormula('F', topRows, amtDec),
      rB.pem,
      buildSumFormula('H', topRows, amtDec),
      rP.pem,
      buildSumFormula('J', topRows, amtDec),
      rC.pem,
      'subtotal'
    );
    // Exact period PEM sanity check: vL = rC.pem - rP.pem === perPemVal
    void perPemVal;

    const cPecF = [`F${cPemRow}`];
    const cPecH = [`H${cPemRow}`];
    const cPecJ = [`J${cPemRow}`];

    if (applied('overhead')) {
      const r = certRows.length + 2;
      pushCertTotal(
        doc.overhead.replace('{rate}', String(budget.rates.overhead)),
        budget.rates.overhead / 100,
        `ROUND(F${cPemRow}*D${r},${amtDec})`, rB.ov,
        ofRate('overhead', ratesThen, `ROUND(H${cPemRow}*D${r},${amtDec})`), rP.ov,
        ofRate('overhead', ratesNow, `ROUND(J${cPemRow}*D${r},${amtDec})`), rC.ov,
        'subtotal'
      );
      cPecF.push(`F${r}`); cPecH.push(`H${r}`); cPecJ.push(`J${r}`);
    }
    if (applied('profit')) {
      const r = certRows.length + 2;
      pushCertTotal(
        doc.profit.replace('{rate}', String(budget.rates.profit)),
        budget.rates.profit / 100,
        `ROUND(F${cPemRow}*D${r},${amtDec})`, rB.pr,
        ofRate('profit', ratesThen, `ROUND(H${cPemRow}*D${r},${amtDec})`), rP.pr,
        ofRate('profit', ratesNow, `ROUND(J${cPemRow}*D${r},${amtDec})`), rC.pr,
        'subtotal'
      );
      cPecF.push(`F${r}`); cPecH.push(`H${r}`); cPecJ.push(`J${r}`);
    }

    const cPecRow =
      cPecF.length > 1
        ? pushCertTotal(
            doc.pec,
            null,
            `ROUND(${cPecF.join('+')},${amtDec})`, rB.pec,
            `ROUND(${cPecH.join('+')},${amtDec})`, rP.pec,
            `ROUND(${cPecJ.join('+')},${amtDec})`, rC.pec,
            'subtotal'
          )
        : cPemRow;

    let cBaseRow = cPecRow;
    if (applied('discount')) {
      const dr = certRows.length + 2;
      pushCertTotal(
        doc.discount.replace('{rate}', String(budget.rates.discount)),
        budget.rates.discount / 100,
        `ROUND(F${cPecRow}*D${dr},${amtDec})`, rB.disc,
        ofRate('discount', ratesThen, `ROUND(H${cPecRow}*D${dr},${amtDec})`), rP.disc,
        ofRate('discount', ratesNow, `ROUND(J${cPecRow}*D${dr},${amtDec})`), rC.disc,
        'subtotal'
      );
      cBaseRow = pushCertTotal(
        doc.netAfterDiscount,
        null,
        `ROUND(F${cPecRow}-F${dr},${amtDec})`, rB.net,
        `ROUND(H${cPecRow}-H${dr},${amtDec})`, rP.net,
        `ROUND(J${cPecRow}-J${dr},${amtDec})`, rC.net,
        'subtotal'
      );
    }

    let cVatRow: number | null = null;
    if (applied('vat')) {
      const vr = certRows.length + 2;
      cVatRow = pushCertTotal(
        doc.vat.replace('{rate}', String(budget.rates.vat)),
        budget.rates.vat / 100,
        `ROUND(F${cBaseRow}*D${vr},${amtDec})`, rB.vat,
        ofRate('vat', ratesThen, `ROUND(H${cBaseRow}*D${vr},${amtDec})`), rP.vat,
        ofRate('vat', ratesNow, `ROUND(J${cBaseRow}*D${vr},${amtDec})`), rC.vat,
        'subtotal'
      );
    }

    pushCertTotal(
      doc.grandTotal,
      null,
      cVatRow !== null ? `ROUND(F${cBaseRow}+F${cVatRow},${amtDec})` : `F${cBaseRow}`, rB.total,
      cVatRow !== null ? `ROUND(H${cBaseRow}+H${cVatRow},${amtDec})` : `H${cBaseRow}`, rP.total,
      cVatRow !== null ? `ROUND(J${cBaseRow}+J${cVatRow},${amtDec})` : `J${cBaseRow}`, rC.total,
      'total'
    );

    sheets.push({
      name: certSheetName,
      headers: certHeaders,
      rows: certRows,
      colWidths: [14, 8, 38, 12, 13, 15, 12, 15, 12, 15, 12, 15, 10],
      freezeRow: 1
    });

    // Optional sheet: Certified lines detail (A4) when certification carries line-level breakdown
    const hasCertifiedLines =
      (cert.lines && Object.keys(cert.lines).length > 0) ||
      (options.previousCertification?.lines && Object.keys(options.previousCertification.lines).length > 0);
    if (hasCertifiedLines) {
      const lineRows: XlsxCellInput[][] = [];
      const lineKey = (l: MeasurementLine) => JSON.stringify([l.comment, l.kind, l.dims, l.formula ?? '', l.guids]);
      const selectedLeaves = selectedChapters.flatMap((ch) => (ch.chapter ? leavesOf(ch) : [ch]));
      for (const item of selectedLeaves) {
        const hasOwn =
          (cert.lines && Object.hasOwn(cert.lines, item.id)) ||
          (options.previousCertification?.lines && Object.hasOwn(options.previousCertification.lines, item.id));
        if (!hasOwn) continue;
        const curDetail = linesOf(budget, item, cert);
        const prevDetail = linesOf(budget, item, options.previousCertification);
        const prevByAt = new Map<number, number>();
        const prevGone: Array<{ key: string; qty: number; used: boolean }> = [];
        for (const pr of prevDetail.rows) {
          if (pr.at !== null) prevByAt.set(pr.at, pr.quantity);
          else prevGone.push({ key: lineKey(pr.line), qty: pr.quantity, used: false });
        }
        const factorVal = item.factor ?? '';
        for (const lr of curDetail.rows) {
          let prevQ = 0;
          if (lr.at !== null) prevQ = prevByAt.get(lr.at) ?? 0;
          else {
            const k = lineKey(lr.line);
            const hit = prevGone.find((pg) => !pg.used && pg.key === k);
            if (hit) {
              hit.used = true;
              prevQ = hit.qty;
            }
          }
          if (prevQ === 0 && lr.quantity === 0) continue;
          const periodQ = roundTo(lr.quantity - prevQ, budget.decimals.lineQuantity);
          lineRows.push([
            item.code,
            titleOf(budget, item.concept) || item.code,
            lr.line.comment,
            lr.at === null ? doc.statusGone : doc.statusActive,
            { value: lr.whole, style: 'quantity' },
            { value: prevQ, style: 'quantity' },
            { value: periodQ, style: 'quantity' },
            { value: lr.quantity, style: 'quantity' },
            factorVal
          ]);
        }
        for (const pg of prevGone) {
          if (pg.used || pg.qty === 0) continue;
          const match = prevDetail.rows.find((pr) => pr.at === null && lineKey(pr.line) === pg.key);
          lineRows.push([
            item.code,
            titleOf(budget, item.concept) || item.code,
            match?.line.comment || doc.certLineGone,
            doc.statusGone,
            { value: pg.qty, style: 'quantity' },
            { value: pg.qty, style: 'quantity' },
            { value: roundTo(-pg.qty, budget.decimals.lineQuantity), style: 'quantity' },
            { value: 0, style: 'quantity' },
            factorVal
          ]);
        }
        if (curDetail.rest !== 0 || prevDetail.rest !== 0) {
          lineRows.push([
            item.code,
            titleOf(budget, item.concept) || item.code,
            doc.certLineRest,
            doc.statusRest,
            '',
            { value: prevDetail.rest, style: 'quantity' },
            { value: roundTo(curDetail.rest - prevDetail.rest, budget.decimals.quantity), style: 'quantity' },
            { value: curDetail.rest, style: 'quantity' },
            ''
          ]);
        }
      }
      if (lineRows.length > 0) {
        sheets.push({
          name: doc.sheetCertLines.slice(0, 31),
          headers: [
            doc.colCode,
            doc.colDescription,
            doc.colComment,
            doc.colLineStatus,
            doc.colMeasured,
            doc.colPrevQty,
            doc.colPeriodQty,
            doc.colCumQty,
            doc.colFactor
          ],
          rows: lineRows,
          colWidths: [14, 34, 32, 12, 12, 12, 12, 12, 10],
          freezeRow: 1
        });
      }
    }
  }

  // Optional sheet: Costs & margins (A3), when it is asked for and the budget has item costs
  const margins = options.includeCosts ? budgetMargins({ budget, amounts }) : null;
  if (margins) {
    const costRows: XlsxCellInput[][] = [];
    const selectedLeafSet = new Set<string>();
    const walkCosts = (node: BudgetItem, depth: number) => {
      const fig = margins.items.get(node.id) ?? { cost: 0, sale: 0, missing: 0 };
      if (node.chapter) {
        const chMgn = marginOf(fig, budget);
        const chK = kOf(fig.sale, fig.cost);
        const st = depth === 0 ? 'chapter' : 'subtotal';
        const mSt = depth === 0 ? 'chapterMoney' : 'subtotalMoney';
        costRows.push([
          { value: node.code, style: st },
          { value: '', style: st },
          { value: titleOf(budget, node.concept) || node.code, style: st },
          { value: '', style: st },
          { value: '', style: st },
          chK !== null ? { value: roundTo(chK, 4), style: st } : { value: '', style: st },
          { value: '', style: st },
          { value: fig.cost, style: mSt },
          { value: fig.sale, style: mSt },
          { value: chMgn, style: mSt },
          fig.sale !== 0 ? { value: chMgn / fig.sale, style: 'chapterPercent' } : { value: '', style: st }
        ]);
        for (const child of node.children) walkCosts(child, depth + 1);
      } else {
        selectedLeafSet.add(node.id);
        const concept = conceptOf(budget, node.concept);
        const isPercent = amounts.percentItems.has(node.id);
        const unitCost = isPercent ? undefined : costOf(budget, node);
        const hasCost = fig.missing === 0 && (unitCost !== undefined || isPercent || node.quantity === 0);
        const salePrice = amounts.items.get(node.id)?.price ?? 0;
        const mgn = marginOf(fig, budget);
        const kVal = kOf(fig.sale, fig.cost);
        costRows.push([
          node.code,
          concept?.unit ?? '',
          titleOf(budget, node.concept) || node.code,
          { value: node.quantity, style: isPercent ? 'percent' : 'quantity' },
          unitCost !== undefined ? { value: unitCost, style: 'price' } : hasCost ? '' : doc.costsWithoutCost,
          kVal !== null ? roundTo(kVal, 4) : '',
          { value: salePrice, style: 'price' },
          hasCost ? { value: fig.cost, style: 'money' } : '',
          hasCost ? { value: fig.sale, style: 'money' } : '',
          hasCost ? { value: mgn, style: 'money' } : '',
          hasCost && fig.sale !== 0 ? { value: mgn / fig.sale, style: 'percent' } : ''
        ]);
      }
    };
    for (const ch of selectedChapters) walkCosts(ch, 0);

    const isFull = selectedChapters.length === budget.root.children.length;
    const rootFig = margins.items.get(budget.root.id) ?? { cost: 0, sale: 0, missing: 0 };
    const totCost = isFull
      ? rootFig.cost
      : roundTo(selectedChapters.reduce((s, ch) => s + (margins.items.get(ch.id)?.cost ?? 0), 0), amtDec);
    const totSale = isFull
      ? rootFig.sale
      : roundTo(selectedChapters.reduce((s, ch) => s + (margins.items.get(ch.id)?.sale ?? 0), 0), amtDec);
    const directMgn = roundTo(totSale - totCost, amtDec);
    const totK = kOf(totSale, totCost);
    const contractSale = isFull
      ? margins.contract
      : (() => {
          const ov = roundTo((totSale * budget.rates.overhead) / 100, amtDec);
          const pr = roundTo((totSale * budget.rates.profit) / 100, amtDec);
          const pec = roundTo(totSale + ov + pr, amtDec);
          const disc = roundTo((pec * budget.rates.discount) / 100, amtDec);
          return roundTo(pec - disc, amtDec);
        })();
    const contractMgn = roundTo(contractSale - totCost, amtDec);

    costRows.push(['', '', '', '', '', '', '', '', '', '', '']);
    costRows.push([
      '',
      '',
      { value: doc.costsDirectMargin, style: 'subtotal' },
      '',
      '',
      totK !== null ? { value: roundTo(totK, 4), style: 'subtotal' } : '',
      '',
      { value: totCost, style: 'subtotalMoney' },
      { value: totSale, style: 'subtotalMoney' },
      { value: directMgn, style: 'subtotalMoney' },
      totSale !== 0 ? { value: directMgn / totSale, style: 'percent' } : ''
    ]);
    costRows.push([
      '',
      '',
      { value: doc.costsContractMargin, style: 'total' },
      '',
      '',
      '',
      '',
      { value: totCost, style: 'totalMoney' },
      { value: contractSale, style: 'totalMoney' },
      { value: contractMgn, style: 'totalMoney' },
      contractSale !== 0 ? { value: contractMgn / contractSale, style: 'totalPercent' } : ''
    ]);

    const missingInScope = margins.missing.filter((id) => selectedLeafSet.has(id));
    if (missingInScope.length > 0) {
      costRows.push(['', '', doc.costsMissingWarn.replace('{count}', String(missingInScope.length)), '', '', '', '', '', '', '', '']);
    }

    sheets.push({
      name: doc.sheetCosts.slice(0, 31),
      headers: [
        doc.colCode,
        doc.colUnit,
        doc.colDescription,
        doc.colQuantity,
        doc.colUnitCost,
        doc.colK,
        doc.colPrice,
        doc.colCostAmt,
        doc.colSaleAmt,
        doc.colMargin,
        doc.colMarginPct
      ],
      rows: costRows,
      colWidths: [14, 8, 36, 12, 13, 9, 13, 15, 15, 15, 10],
      freezeRow: 1
    });
  }

  // Optional sheet: Item attachments & BC3 external file references (A7)
  const parsedBc3Refs =
    budget.rawRecords.length > 0 ? parseBc3Attachments(budget.rawRecords, budget.header.baseUrl) : new Map();
  if (totalAttachmentsCount(budget) > 0 || parsedBc3Refs.size > 0) {
    const attRows: XlsxCellInput[][] = [];
    const seenConcepts = new Set<string>();
    const visitAtt = (node: BudgetItem) => {
      if (!seenConcepts.has(node.concept)) {
        seenConcepts.add(node.concept);
        const summary = titleOf(budget, node.concept) || node.code;
        const local = attachmentsOf(budget, node.concept);
        for (const att of local) {
          attRows.push([
            node.code,
            summary,
            att.name,
            att.kind === 'image' ? doc.kindImage : doc.kindFile,
            att.caption ?? '',
            att.size,
            att.includeInReport ? doc.yesLabel : doc.noLabel
          ]);
        }
        const concept = conceptOf(budget, node.concept);
        const codes = [concept?.code ?? node.code, ...(concept?.aliases ?? [])].map((c) => c.trim().replace(/#+$/, ''));
        for (const code of codes) {
          for (const ref of parsedBc3Refs.get(code) ?? []) {
            const refBase = normalizedRefFileName(ref.fileName);
            const already = local.some((a) => a.bc3Ref === ref.fileName || normalizedRefFileName(a.name) === refBase);
            if (!already) {
              attRows.push([
                node.code,
                summary,
                ref.fileName,
                doc.kindBc3Ref,
                ref.description ?? '',
                '',
                doc.yesLabel
              ]);
            }
          }
        }
      }
      for (const child of node.children) visitAtt(child);
    };
    for (const ch of selectedChapters) visitAtt(ch);
    if (attRows.length > 0) {
      sheets.push({
        name: doc.sheetAttachments.slice(0, 31),
        headers: [
          doc.colCode,
          doc.colDescription,
          doc.colAttFile,
          doc.colAttKind,
          doc.colAttCaption,
          doc.colAttSize,
          doc.colAttInReport
        ],
        rows: attRows,
        colWidths: [14, 34, 28, 16, 30, 12, 12],
        freezeRow: 1
      });
    }
  }

  // Optional sheet: Change orders (B1)
  const changeOrders = options.includeChangeOrders !== false ? ordersOf(budget) : [];
  if (changeOrders.length > 0) {
    const readLite = { budget, amounts, warnings: [], charset: 'UTF-8' as const };
    const oTotals = ordersTotals(readLite);
    const statusLabel = (status: string, applied: boolean): string => {
      if (applied) return doc.ordersStatus_applied;
      if (status === 'sent') return doc.ordersStatus_sent;
      if (status === 'approved') return doc.ordersStatus_approved;
      if (status === 'rejected') return doc.ordersStatus_rejected;
      return doc.ordersStatus_draft;
    };

    const orderRows: XlsxCellInput[][] = [];
    for (const [key, order] of changeOrders) {
      const delta = order.applied
        ? roundTo(order.applied.now - order.applied.before, budget.decimals.amount)
        : roundTo(oTotals.each.get(key)?.pem ?? 0, budget.decimals.amount);
      orderRows.push([
        { value: order.number, style: 'chapter' },
        { value: order.date || '', style: 'chapter' },
        { value: order.title || `#${order.number}`, style: 'chapter' },
        { value: statusLabel(order.status, Boolean(order.applied)), style: 'chapter' },
        { value: order.lines.length, style: 'chapter' },
        { value: delta, style: 'subtotalMoney' }
      ]);
      const trial = order.applied ? null : tryOrder(readLite, order);
      order.lines.forEach((ln, li) => {
        const problem = trial?.lines[li]?.problem ?? null;
        const detail =
          ln.kind === 'new'
            ? `${doc.ordersLineNew}: ${ln.code || '—'} · ${ln.summary}`
            : `${ln.code} · ${ln.summary}` +
              (ln.quantity !== 0 ? ` (${ln.quantity > 0 ? '+' : ''}${ln.quantity} ${ln.unit})` : '') +
              (ln.price !== null ? ` · ${doc.ordersLinePrice.replace('{price}', String(ln.price))}` : '');
        orderRows.push([
          '',
          '',
          detail,
          problem ? doc.ordersLineProblem : '',
          ln.kind === 'new' ? { value: ln.quantity, style: 'quantity' } : ln.quantity !== 0 ? { value: ln.quantity, style: 'quantity' } : '',
          ln.kind === 'new'
            ? { value: roundTo(ln.quantity * ln.price, budget.decimals.amount), style: 'money' }
            : ''
        ]);
      });
    }

    orderRows.push(['', '', '', '', '', '']);
    orderRows.push(['', '', { value: doc.ordersPemNow, style: 'subtotal' }, '', '', { value: oTotals.now, style: 'subtotalMoney' }]);
    orderRows.push(['', '', { value: doc.ordersAppliedDelta, style: 'subtotal' }, '', '', { value: oTotals.applied, style: 'subtotalMoney' }]);
    orderRows.push(['', '', { value: doc.ordersPemApproved, style: 'subtotal' }, '', '', { value: oTotals.approved, style: 'subtotalMoney' }]);
    orderRows.push(['', '', { value: doc.ordersPemPending, style: 'total' }, '', '', { value: oTotals.pending, style: 'totalMoney' }]);

    sheets.push({
      name: doc.sheetChangeOrders.slice(0, 31),
      headers: [
        doc.ordersColNumber,
        doc.ordersColDate,
        doc.ordersColTitle,
        doc.ordersColStatus,
        doc.ordersColLines,
        doc.ordersColDelta
      ],
      rows: orderRows,
      colWidths: [10, 14, 44, 16, 12, 16],
      freezeRow: 1
    });
  }

  // Optional sheet: Waste management (C2)
  if (options.includeWaste !== false) {
    const wasteSum = computeWasteSummary(
      { budget, amounts },
      { locale: options.locale, chapterIds: options.chapterIds }
    );
    if (wasteSum.byLer.length > 0) {
      const norm = (options.locale || 'es').trim().toLowerCase();
      const ws = norm.startsWith('gl') ? gl.costTools.waste : norm.startsWith('en') ? en.costTools.waste : es.costTools.waste;
      const wasteRows: XlsxCellInput[][] = [
        ...wasteSum.byLer.map((r): XlsxCellInput[] => [
          r.ler,
          r.name,
          ws.categories[r.category],
          ws.treatments[r.treatment],
          r.hazardous ? ws.yes : ws.no,
          { value: r.volumeM3, style: 'quantity' },
          { value: r.weightT, style: 'quantity' },
          { value: r.containers, style: 'number' },
          { value: r.cost, style: 'money' }
        ]),
        [
          { value: ws.totalLabel, style: 'total' },
          '',
          '',
          '',
          '',
          { value: wasteSum.totals.volumeM3, style: 'total' },
          { value: wasteSum.totals.weightT, style: 'total' },
          { value: wasteSum.totals.containers, style: 'total' },
          { value: wasteSum.totals.managementCost, style: 'totalMoney' }
        ]
      ];
      sheets.push({
        name: doc.sheetWaste.slice(0, 31),
        headers: [
          ws.colLer,
          ws.colDescription,
          ws.colCategory,
          ws.colTreatment,
          ws.colHazardous,
          ws.colVolume,
          ws.colWeight,
          ws.colContainers,
          ws.colCost
        ],
        rows: wasteRows,
        colWidths: [14, 38, 18, 18, 12, 13, 13, 10, 15],
        freezeRow: 1
      });
    }
  }

  // Optional sheet: Carbon footprint & environmental impacts (C3)
  if (options.includeCarbon !== false) {
    const carbonSum = computeCarbonSummary({ budget, amounts }, { chapterIds: options.chapterIds });
    if (carbonSum.totals.coveredItems > 0) {
      const norm = (options.locale || 'es').trim().toLowerCase();
      const cs = norm.startsWith('gl') ? gl.costTools.carbon : norm.startsWith('en') ? en.costTools.carbon : es.costTools.carbon;
      const carbonRows: XlsxCellInput[][] = [
        ...carbonSum.byChapter.map((c): XlsxCellInput[] => [
          c.code,
          c.title,
          { value: c.pemAmount, style: 'money' },
          { value: c.gwpKgCo2e, style: 'quantity' },
          { value: c.shareGwpPct / 100, style: 'percent' },
          { value: c.energyMj, style: 'number' },
          { value: c.waterM3, style: 'quantity' },
          { value: c.acidificationKgSo2e, style: 'quantity' }
        ]),
        [
          { value: cs.totalLabel, style: 'total' },
          '',
          { value: carbonSum.totals.totalPem, style: 'totalMoney' },
          { value: carbonSum.totals.gwpKgCo2e, style: 'total' },
          { value: 1, style: 'totalPercent' },
          { value: carbonSum.totals.energyMj, style: 'total' },
          { value: carbonSum.totals.waterM3, style: 'total' },
          { value: carbonSum.totals.acidificationKgSo2e, style: 'total' }
        ]
      ];
      sheets.push({
        name: doc.sheetCarbon.slice(0, 31),
        headers: [
          cs.colChapter,
          cs.colSummary,
          cs.colPem,
          cs.colGwp,
          cs.colShare,
          cs.colEnergy,
          cs.colWater,
          cs.colAcid
        ],
        rows: carbonRows,
        colWidths: [14, 38, 16, 15, 12, 14, 14, 14],
        freezeRow: 1
      });
    }
  }

  // Optional sheet: Quality control plan (C4)
  if (options.includeQuality !== false) {
    const qSum = evaluateQualityPlan({ budget, amounts });
    if (qSum.checks.length > 0) {
      const norm = (options.locale || 'es').trim().toLowerCase();
      const qs = norm.startsWith('gl') ? gl.costTools.quality : norm.startsWith('en') ? en.costTools.quality : es.costTools.quality;
      const qRows: XlsxCellInput[][] = [
        ...qSum.checks.map((row): XlsxCellInput[] => [
          row.check.code,
          row.check.title,
          qs.categories[row.check.category],
          row.check.itemCode,
          row.check.standard,
          { value: row.check.plannedCount, style: 'number' },
          { value: row.executedCount, style: 'number' },
          { value: row.failedCount, style: 'number' },
          qs.statuses[row.status],
          { value: row.estimatedCost, style: 'money' }
        ]),
        [
          { value: qs.totalLabel, style: 'total' },
          '',
          '',
          '',
          '',
          { value: qSum.totals.totalPlanned, style: 'total' },
          { value: qSum.totals.totalExecuted, style: 'total' },
          { value: qSum.totals.failedCount, style: 'total' },
          '',
          { value: qSum.totals.estimatedCost, style: 'totalMoney' }
        ]
      ];
      sheets.push({
        name: doc.sheetQuality.slice(0, 31),
        headers: [qs.colCode, qs.colTitle, qs.colCategory, qs.colItem, qs.colStandard, qs.colPlanned, qs.colExecuted, qs.colFailed, qs.colStatus, qs.colCost],
        rows: qRows,
        colWidths: [12, 34, 16, 12, 24, 10, 10, 10, 15, 14],
        freezeRow: 1
      });
    }
  }

  // Optional sheet: Safety & Health Study (C5) when measures exist
  if (options.includeSafety !== false) {
    const sSum = evaluateSafetyStudy({ budget, amounts });
    if (sSum.measures.length > 0) {
      const ss = safetyLocaleFor(options.locale);
      const decAmt = Math.abs(budget.decimals.amount);
      const sRows: XlsxCellInput[][] = sSum.measures.map((row, idx) => {
        const rNum = idx + 2;
        return [
          row.measure.code,
          ss.categories[row.measure.category],
          row.measure.title,
          row.measure.unit,
          { value: row.measure.quantity, style: 'quantity' },
          { value: row.measure.unitPrice, style: 'price' },
          { formula: `ROUND(E${rNum}*F${rNum},${decAmt})`, value: row.amount, style: 'money' },
          row.measure.standard
        ];
      });
      sRows.push([
        { value: ss.totalLabel, style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { formula: `ROUND(SUM(G2:G${sSum.measures.length + 1}),${decAmt})`, value: sSum.safetyPem, style: 'totalMoney' },
        { value: '', style: 'total' }
      ]);
      sheets.push({
        name: doc.sheetSafety.slice(0, 31),
        headers: [ss.colCode, ss.colCategory, ss.colTitle, ss.colUnit, ss.colQty, ss.colPrice, ss.colAmount, ss.colStandard],
        rows: sRows,
        colWidths: [14, 24, 38, 8, 12, 14, 15, 22],
        freezeRow: 1
      });
    }
  }

  // Optional sheet: Operation & Maintenance Plan (C6) when tasks exist
  if (options.includeMaintenance !== false) {
    const mSum = evaluateMaintenancePlan({ budget, amounts });
    if (mSum.tasks.length > 0) {
      const ms = maintenanceLocaleFor(options.locale);
      const decAmt = Math.abs(budget.decimals.amount);
      const mRows: XlsxCellInput[][] = mSum.tasks.map((row, idx) => {
        const rNum = idx + 2;
        return [
          row.task.code,
          ms.systems[row.task.system],
          row.task.title,
          row.task.frequencyMonths,
          ms.roles[row.task.responsible],
          { value: row.resolvedGuids.length, style: 'quantity' },
          { value: row.occurrencesInHorizon, style: 'quantity' },
          { value: roundTo(row.task.unitCost, decAmt), style: 'price' },
          { formula: `ROUND(G${rNum}*H${rNum},${decAmt})`, value: row.horizonCost, style: 'money' }
        ];
      });
      mRows.push([
        { value: ms.totalLabel, style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { value: '', style: 'total' },
        { formula: `ROUND(SUM(I2:I${mSum.tasks.length + 1}),${decAmt})`, value: mSum.totalHorizonCost, style: 'totalMoney' }
      ]);
      sheets.push({
        name: doc.sheetMaintenance.slice(0, 31),
        headers: [ms.colCode, ms.colSystem, ms.colTitle, ms.colFrequency, ms.colResponsible, ms.colElements, ms.colOperations, ms.colUnitCost, ms.colHorizonCost],
        rows: mRows,
        colWidths: [14, 24, 38, 12, 22, 10, 10, 13, 15],
        freezeRow: 1
      });
    }
  }

  // Optional internal sheets: Purchases (B2), Contracts (B3), Deliveries & Invoices (B4)
  if (options.includePurchases === true) {
    const today = (options.header?.date ?? '').trim() || new Date().toISOString().slice(0, 10);
    const readLite = { budget, amounts };
    const requests = papersOf(budget, 'requests');
    if (requests.length > 0) {
      const reqRows: XlsxCellInput[][] = [];
      for (const [, req] of requests) {
        const cmp = compareQuotes(readLite, req, today);
        req.quotes.forEach((qt, idx) => {
          const qs = cmp.quotes[idx];
          reqRows.push([
            req.number,
            req.title,
            supplierName(budget, qt.supplier) || qt.supplier,
            qs.rank ?? '',
            { value: qs.total, style: 'money' },
            qs.difference !== null ? { value: qs.difference, style: 'money' } : '',
            qs.missing
          ]);
        });
      }
      sheets.push({
        name: doc.sheetRequests.slice(0, 31),
        headers: [doc.ordersColNumber, doc.ordersColTitle, doc.purchasesColSupplier, doc.purchasesRank, doc.purchasesColBase, doc.purchasesDiff, doc.purchasesColProblems],
        rows: reqRows,
        colWidths: [10, 32, 26, 10, 15, 15, 10],
        freezeRow: 1
      });
    }
    const contracts = papersOf(budget, 'contracts');
    if (contracts.length > 0) {
      const ctRows: XlsxCellInput[][] = contracts.map(([, ct]) => {
        const sums = paperTotals(budget, ct);
        const exp = expectedTotal(readLite, ct);
        const probs = contractProblems(readLite, ct);
        return [
          ct.number,
          ct.title,
          supplierName(budget, ct.supplier),
          catalogueOf(options.locale).cost.contracts.status[ct.status],
          { value: sums.base, style: 'money' },
          { value: sums.vat, style: 'money' },
          { value: sums.retention, style: 'money' },
          { value: sums.due, style: 'money' },
          { value: roundTo(exp.agreed - exp.expected, budget.decimals.amount), style: 'money' },
          probs.size
        ];
      });
      sheets.push({
        name: doc.sheetContracts.slice(0, 31),
        headers: [doc.ordersColNumber, doc.ordersColTitle, doc.purchasesColSupplier, doc.purchasesColStatus, doc.purchasesColBase, doc.purchasesColVat, doc.purchasesColRetention, doc.purchasesColDue, doc.purchasesDiff, doc.purchasesColProblems],
        rows: ctRows,
        colWidths: [10, 30, 24, 14, 14, 13, 13, 14, 14, 10],
        freezeRow: 1
      });
    }
    const deliveries = papersOf(budget, 'deliveries');
    if (deliveries.length > 0) {
      const delRows: XlsxCellInput[][] = deliveries.map(([key, del]) => [
        del.number,
        del.date,
        supplierName(budget, del.supplier),
        del.lines.length,
        deliveryProblems(budget, key, del).count
      ]);
      sheets.push({
        name: doc.sheetDeliveries.slice(0, 31),
        headers: [doc.ordersColNumber, doc.ordersColDate, doc.purchasesColSupplier, doc.ordersColLines, doc.purchasesColProblems],
        rows: delRows,
        colWidths: [14, 14, 30, 12, 12],
        freezeRow: 1
      });
    }
    const invoices = papersOf(budget, 'invoices');
    if (invoices.length > 0) {
      const certList = options.certifications ?? (options.certification ? [options.certification] : []);
      const periods = certifiedPeriods(budget, amounts, certList);
      const invRows: XlsxCellInput[][] = invoices.map(([key, inv]) => {
        const sums = paperTotals(budget, inv);
        const probs = invoiceProblems(budget, key, inv, periods);
        return [
          inv.number,
          inv.date,
          inv.kind === 'issued' ? inv.customer : supplierName(budget, inv.supplier),
          catalogueOf(options.locale).cost.invoices.status[inv.status],
          { value: sums.base, style: 'money' },
          { value: sums.vat, style: 'money' },
          { value: sums.retention, style: 'money' },
          { value: sums.due, style: 'money' },
          probs.count
        ];
      });
      sheets.push({
        name: doc.sheetInvoices.slice(0, 31),
        headers: [doc.ordersColNumber, doc.ordersColDate, doc.purchasesColSupplier, doc.purchasesColStatus, doc.purchasesColBase, doc.purchasesColVat, doc.purchasesColRetention, doc.purchasesColDue, doc.purchasesColProblems],
        rows: invRows,
        colWidths: [14, 14, 28, 14, 14, 13, 13, 14, 10],
        freezeRow: 1
      });
    }
  }

  // Optional internal sheets: Real Cost & Profit (B5), Cash Flow (B6) & Accounting Entries (B7)
  if (options.includeResults === true) {
    const certList = options.certifications ?? (options.certification ? [options.certification] : []);
    const today = (options.header?.date ?? '').trim() || new Date().toISOString().slice(0, 10);
    const readLite = { budget, amounts };

    // B5: Real cost & profit
    const res = workResults(readLite, certList);
    const resRows: XlsxCellInput[][] = [];
    const visitRes = (item: BudgetItem) => {
      const r = res.items.get(item.id);
      if (r) {
        const profitEnd = r.final !== null ? roundTo(r.knownSale - r.final, budget.decimals.amount) : null;
        resRows.push([
          item.code,
          titleOf(budget, item.concept),
          r.planned !== null ? { value: r.planned, style: 'money' } : '',
          { value: r.spent, style: 'money' },
          r.final !== null ? { value: r.final, style: 'money' } : '',
          r.overEnd !== null ? { value: r.overEnd, style: 'money' } : '',
          { value: r.knownSale, style: 'money' },
          profitEnd !== null ? { value: profitEnd, style: 'money' } : '',
          r.missing
        ]);
      }
      for (const ch of item.children) visitRes(ch);
    };
    for (const ch of selectedChapters) visitRes(ch);
    if (resRows.length > 0) {
      sheets.push({
        name: doc.sheetResults.slice(0, 31),
        headers: [doc.colCode, doc.colDescription, doc.resultsColPlanned, doc.resultsColSpent, doc.resultsColFinal, doc.resultsColDev, doc.resultsColSale, doc.resultsColProfit, doc.resultsColMissing],
        rows: resRows,
        colWidths: [14, 36, 14, 14, 14, 14, 14, 14, 12],
        freezeRow: 1
      });
    }

    // B6: Cash Flow
    const cf = cashFlow(readLite, certList, { today, plan: options.planMonths ?? null, forecast: true, results: res });
    if (cf.months.length > 0) {
      const cfRows: XlsxCellInput[][] = cf.months.map((m) => [
        m.month,
        { value: m.in, style: 'money' },
        { value: m.out, style: 'money' },
        { value: m.balance, style: 'money' },
        doc[CASH_LABEL[cashMonthKind(m, today)]]
      ]);
      sheets.push({
        name: doc.sheetCashFlow.slice(0, 31),
        headers: [doc.cashColMonth, doc.cashColIn, doc.cashColOut, doc.cashColBalance, doc.cashColKind],
        rows: cfRows,
        colWidths: [14, 16, 16, 16, 16],
        freezeRow: 1
      });
    }

    // B7: Accounting entries
    const books = booksOf(budget, '', '');
    if (books.entries.length > 0) {
      const accRows: XlsxCellInput[][] = [];
      for (const entry of books.entries) {
        for (const line of entry.lines) {
          accRows.push([
            entry.number,
            entry.date,
            entry.document,
            entry.name,
            line.account,
            { value: line.debit, style: 'money' },
            { value: line.credit, style: 'money' }
          ]);
        }
      }
      sheets.push({
        name: doc.sheetAccounting.slice(0, 31),
        headers: [doc.ordersColNumber, doc.ordersColDate, doc.accColDoc, doc.purchasesColSupplier, doc.accColAccount, doc.accDebit, doc.accCredit],
        rows: accRows,
        colWidths: [10, 13, 18, 28, 14, 14, 14],
        freezeRow: 1
      });
    }
  }

  return {
    sheets,
    options: {
      numberFormats: {
        money: numberFormatForDecimals(budget.decimals.amount, budget.currency),
        price: numberFormatForDecimals(budget.decimals.itemPrice, budget.currency),
        quantity: numberFormatForDecimals(budget.decimals.quantity),
        // With one decimal, 1.25 % would be seen as 1.3 %.
        percent: '0.0##%'
      }
    }
  };
}

/** Generates a complete `.xlsx` binary workbook for the budget (Summary, Budget, Measurements, Certification). */
export async function exportBudgetExcel(
  budget: Budget,
  amounts: BudgetAmounts,
  options: BudgetExcelOptions
): Promise<Uint8Array> {
  const built = buildBudgetExcelSheets(budget, amounts, options);
  return writeXlsxWorkbook(built.sheets, built.options);
}
