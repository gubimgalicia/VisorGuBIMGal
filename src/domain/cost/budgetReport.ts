import { catalogueOf, en, es, gl, type I18nCatalogue, intlTag } from '../../shared/i18n';
import { amountInWords } from './amountInWords';
import {
  breakdownAmounts,
  type BreakdownAmount,
  type BudgetAmounts
} from './amounts';
import {
  evaluateCertification,
  originalId,
  type Certification,
  type CertificationItemRow,
  type CertificationSummary
} from './certification';
import { linesOf } from './certifiedLines';
import { ordersOf, ordersTotals, tryOrder } from './changeOrders';
import { budgetMargins, costOf, kOf, marginOf, type BudgetMargins } from './itemCosts';
import type { ReportConceptAttachments } from './itemAttachments';
import { lineValue, roundTo } from './measurement';
import { findItem, titleOf } from './budgetRows';
import {
  DEFAULT_ACCENT_COLOR,
  hasCustomFooter,
  type ReportColumnKey,
  type ReportTemplate
} from './reportTemplates';
import {
  buildSpecifications,
  type SpecificationDocument
} from './specifications';
import {
  computeWasteSummary,
  wasteStudyOf,
  type WasteSummary
} from './wasteManagement';
import {
  carbonStudyOf,
  computeCarbonSummary,
  type CarbonSummary
} from './carbonFootprint';
import { contractProblems, contractsTotals, expectedTotal, paperTotals } from './contracts';
import { certifiedPeriods, contractProgress, deliveryProblems, invoiceProblems, invoiceSums } from './invoices';
import { compareQuotes, costsOfRequest, papersOf, supplierName } from './purchases';
import { evaluateQualityPlan, type QualitySummary } from './qualityControl';
import { evaluateSafetyStudy, safetyLocaleFor, type SafetySummary } from './safetyHealth';
import { evaluateMaintenancePlan, maintenanceLocaleFor, type MaintenanceSummary } from './maintenanceManual';
import { workResults } from './workResults';
import { CASH_LABEL, cashFlow, cashMonthKind, type PlanMonth } from './cashFlow';
import { booksOf } from './accounting';
import { conceptOf, type Budget, type BudgetItem, type BudgetRates, type Concept } from './types';

export type BudgetReportKind =
  | 'measurements'
  | 'budget'
  | 'summary'
  | 'priceTable1'
  | 'priceTable2'
  | 'priceJustification'
  | 'resources'
  | 'certification'
  | 'costs'
  | 'changeOrders'
  | 'specifications'
  | 'waste'
  | 'carbon'
  | 'quality'
  | 'safety'
  | 'maintenance'
  | 'purchases'
  | 'invoices'
  | 'results'
  | 'cashFlow'
  | 'accounting';

export const BUDGET_REPORT_KINDS: readonly BudgetReportKind[] = [
  'measurements',
  'budget',
  'summary',
  'priceTable1',
  'priceTable2',
  'priceJustification',
  'resources',
  'certification',
  'costs',
  'changeOrders',
  'specifications',
  'waste',
  'carbon',
  'quality',
  'safety',
  'maintenance',
  'purchases',
  'invoices',
  'results',
  'cashFlow',
  'accounting'
];

export type ReportPaper = 'A4' | 'A3';
export type ReportOrientation = 'portrait' | 'landscape';

export interface BudgetReportHeader {
  project?: string;
  author?: string;
  date?: string;
}

export interface BudgetReportOptions {
  kind: BudgetReportKind;
  paper: ReportPaper;
  orientation: ReportOrientation;
  locale: string;
  header?: BudgetReportHeader;
  /** Top-level chapter `BudgetItem.id`s to include. Omit or empty = all chapters. */
  chapterIds?: readonly string[];
  /** Include long concept texts (`concept.text`) in measurements, budget and price table 1. Default true. */
  includeLongText?: boolean;
  /** Include individual measurement lines in `budget` and `certification` reports. Default true. */
  includeMeasurementLines?: boolean;
  /** Include attached item images and file references (A7) in PDF reports. Default true. */
  includeAttachments?: boolean;
  /** Pre-prepared images/files/BC3 refs keyed by `conceptKey` (from `prepareReportAttachments`). */
  reportAttachments?: Readonly<Record<string, ReportConceptAttachments>>;
  /** Required for `kind === 'certification'`. */
  certification?: Certification | null;
  /** Optional previous certification for period deltas. */
  previousCertification?: Certification | null;
  /** Optional cap on generated pages (used for instant preview on huge budgets). */
  maxPages?: number;
  /** Optional custom report template (logo, header, footer, columns, custom texts, accent color — A6). */
  template?: ReportTemplate | null;
  /** Optional pre-built Technical Specifications document (including open price banks — C1). */
  specificationsDoc?: SpecificationDocument | null;
  /** Optional pre-computed Waste Management summary (C2). */
  wasteSummary?: WasteSummary | null;
  /** Optional pre-computed Carbon Footprint summary (C3). */
  carbonSummary?: CarbonSummary | null;
  /** Optional pre-computed Quality Control summary including live BCF statuses (C4). */
  qualitySummary?: QualitySummary | null;
  /** Optional pre-computed Safety & Health Study summary (C5). */
  safetySummary?: SafetySummary | null;
  /** Optional pre-computed Operation & Maintenance Plan summary (C6). */
  maintenanceSummary?: MaintenanceSummary | null;
  /** Optional monthly schedule plan (used by B6 `cashFlow` report). */
  planMonths?: readonly PlanMonth[] | null;
  /** Optional full list of certifications (used by B4 `invoices`, B5 `results`, B6 `cashFlow`). */
  certifications?: readonly Certification[];
}

export interface BudgetReportTotals {
  pem: number;
  overhead: number;
  profit: number;
  pec: number;
  discount: number;
  net: number;
  vat: number;
  total: number;
}

export type ResourceCategory = 'labour' | 'machinery' | 'materials' | 'other' | 'percent';

export interface AggregatedResource {
  code: string;
  unit: string;
  summary: string;
  category: ResourceCategory;
  unitPrice: number;
  totalQuantity: number;
  totalAmount: number;
  isPercent: boolean;
}

export interface BudgetResourcesSummary {
  resources: AggregatedResource[];
  totalDirectCost: number;
  itemsWithoutBreakdown: number;
  percentItemCount: number;
}

export interface BudgetReportResult {
  pages: string[];
  pageCount: number;
  truncated: boolean;
  itemCount: number;
  totals: BudgetReportTotals;
  /** Non-null for `kind === 'resources'`. */
  resourcesSummary?: BudgetResourcesSummary;
  /** Non-null for `kind === 'certification'` when a certification is provided. */
  certificationSummary?: CertificationSummary;
  /** Non-null for `kind === 'costs'` when the budget has item costs (A3). */
  marginsSummary?: BudgetMargins;
}

const PRINTABLE_MM: Readonly<Record<ReportPaper, Readonly<Record<ReportOrientation, { widthMm: number; heightMm: number }>>>> = {
  A4: {
    landscape: { widthMm: 277, heightMm: 182 },
    portrait: { widthMm: 190, heightMm: 269 }
  },
  A3: {
    landscape: { widthMm: 400, heightMm: 269 },
    portrait: { widthMm: 277, heightMm: 392 }
  }
};

const PALETTE = {
  bg: '#ffffff',
  ink: '#0f172a',
  inkMuted: '#475569',
  accent: '#1e3a8a',
  border: '#94a3b8',
  grid: '#cbd5e1',
  gridLight: '#e2e8f0',
  headerBg: '#1e3a8a',
  headerInk: '#ffffff',
  chapterBg: '#e2e8f0',
  subChapterBg: '#f1f5f9',
  zebraBg: '#f8fafc',
  carryBg: '#f1f5f9',
  totalBg: '#dbeafe',
  warnInk: '#9a3412'
} as const;

type ReportStrings = I18nCatalogue['costTools']['reports'];

function reportStringsFor(locale: string): ReportStrings {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.costTools.reports;
  if (norm.startsWith('en')) return en.costTools.reports;
  return es.costTools.reports;
}

function intlLocaleFor(locale: string): string {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return 'gl-ES';
  if (norm.startsWith('en')) return 'en-US';
  return 'es-ES';
}

function fmtCoord(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const clean = Math.abs(n) < 1e-6 ? 0 : n;
  return Number(clean.toFixed(2)).toString();
}

function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Replace narrow/non-breaking spaces and U+2212 minus so Helvetica metrics and WinAnsi match cleanly. */
function cleanSpaces(text: string): string {
  return text.replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/\u2212/g, '-');
}

/** Advance widths of Helvetica for ASCII 32..126, in 1/1000 em (same table as ganttPrint.ts). */
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
];

function textWidthMm(text: string, fontSizeMm: number, bold = false): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      units += HELVETICA_WIDTHS[code - 32];
    } else {
      const base = text[i].normalize('NFD').charCodeAt(0);
      units += HELVETICA_WIDTHS[base - 32] ?? 650;
    }
  }
  return (units * fontSizeMm * (bold ? 1.07 : 1)) / 1000;
}

function truncateText(text: string, maxWidthMm: number, fontSizeMm: number, bold = false): string {
  if (maxWidthMm <= 0) return '';
  if (textWidthMm(text, fontSizeMm, bold) <= maxWidthMm) return text;
  const chars = [...text];
  while (chars.length > 1 && textWidthMm(`${chars.join('')}...`, fontSizeMm, bold) > maxWidthMm) {
    chars.pop();
  }
  return `${chars.join('').trimEnd()}...`;
}

/** A section of the report. It has those of the whole document that are on paper, so they get their own numbers. */
const section = (number: number, title: string): string => `${number}. ${title.replace(/^\d+\.\s*/, '')}`;

/** Word-wraps text cleanly to fit `maxWidthMm`, respecting newlines and splitting extra-long tokens. */
function wrapText(text: string, maxWidthMm: number, fontSizeMm: number, bold = false): string[] {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean || maxWidthMm <= 1) return [];
  const out: string[] = [];
  const paragraphs = clean.split('\n');
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const words = trimmed.split(/\s+/);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (textWidthMm(candidate, fontSizeMm, bold) <= maxWidthMm) {
        line = candidate;
        continue;
      }
      if (line) {
        out.push(line);
        line = '';
      }
      if (textWidthMm(word, fontSizeMm, bold) <= maxWidthMm) {
        line = word;
      } else {
        // Hard-break a single word longer than the column width.
        let chunk = '';
        for (const ch of word) {
          if (chunk && textWidthMm(chunk + ch, fontSizeMm, bold) > maxWidthMm) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function boxPoly(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  stroke = 'none',
  strokeWidth = 0.18
): string {
  const x2 = x + w;
  const y2 = y + h;
  const pts = `${fmtCoord(x)},${fmtCoord(y)} ${fmtCoord(x2)},${fmtCoord(y)} ${fmtCoord(x2)},${fmtCoord(y2)} ${fmtCoord(x)},${fmtCoord(y2)}`;
  const sw = stroke !== 'none' ? ` stroke-width="${fmtCoord(strokeWidth)}"` : '';
  return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}"${sw}/>`;
}

function lineEl(x1: number, y1: number, x2: number, y2: number, stroke: string, strokeWidth = 0.18): string {
  return `<line x1="${fmtCoord(x1)}" y1="${fmtCoord(y1)}" x2="${fmtCoord(x2)}" y2="${fmtCoord(y2)}" stroke="${stroke}" stroke-width="${fmtCoord(strokeWidth)}"/>`;
}

function textEl(
  x: number,
  y: number,
  content: string,
  fontSizeMm: number,
  fill: string = PALETTE.ink,
  opts?: { bold?: boolean; italic?: boolean }
): string {
  const fw = opts?.bold ? ' font-weight="bold"' : '';
  const fs = opts?.italic ? ' font-style="italic"' : '';
  return `<text x="${fmtCoord(x)}" y="${fmtCoord(y)}" font-size="${fmtCoord(fontSizeMm)}" fill="${fill}"${fw}${fs}>${escapeXml(content)}</text>`;
}

function rightTextEl(
  rightX: number,
  y: number,
  content: string,
  fontSizeMm: number,
  fill: string = PALETTE.ink,
  opts?: { bold?: boolean; italic?: boolean }
): string {
  const w = textWidthMm(content, fontSizeMm, Boolean(opts?.bold));
  return textEl(rightX - w, y, content, fontSizeMm, fill, opts);
}

/** Cached formatters so 60,000 rows format in linear time without allocating Intl objects per cell. */
class ReportFormatter {
  private readonly localeTag: string;
  private readonly moneyFmts = new Map<number, Intl.NumberFormat>();
  private readonly numFmts = new Map<number, Intl.NumberFormat>();
  private readonly plainFmt: Intl.NumberFormat;
  private readonly pctFmt: Intl.NumberFormat;
  private readonly currency: string;
  private readonly amtDec: number;
  private readonly priceDec: number;
  private readonly qtyDec: number;
  private readonly dimDec: number;

  constructor(budget: Budget, locale: string) {
    this.localeTag = intlLocaleFor(locale);
    this.currency = (budget.currency ?? '').trim().toUpperCase();
    this.amtDec = Math.abs(budget.decimals.amount);
    this.priceDec = Math.abs(budget.decimals.itemPrice);
    this.qtyDec = Math.abs(budget.decimals.quantity);
    this.dimDec = Math.abs(budget.decimals.dimensions);
    this.plainFmt = new Intl.NumberFormat(intlTag(this.localeTag), { maximumFractionDigits: 4, useGrouping: true });
    this.pctFmt = new Intl.NumberFormat(intlTag(this.localeTag), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  money(value: number, decimals = this.amtDec): string {
    const d = Math.max(0, Math.min(6, Math.abs(decimals)));
    let nf = this.moneyFmts.get(d);
    if (!nf) {
      const hasIso = /^[A-Z]{3}$/.test(this.currency);
      nf = new Intl.NumberFormat(
        intlTag(this.localeTag),
        hasIso
          ? { style: 'currency', currency: this.currency, minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: true }
          : { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: true }
      );
      this.moneyFmts.set(d, nf);
    }
    const clean = Math.abs(value) < 1e-12 ? 0 : value;
    return cleanSpaces(nf.format(clean));
  }

  price(value: number): string {
    return this.money(value, this.priceDec);
  }

  num(value: number, decimals = this.qtyDec): string {
    const d = Math.max(0, Math.min(6, Math.abs(decimals)));
    let nf = this.numFmts.get(d);
    if (!nf) {
      nf = new Intl.NumberFormat(intlTag(this.localeTag), {
        minimumFractionDigits: d,
        // A file may write more decimals than it says. Cut, the line would not multiply up to its amount.
        maximumFractionDigits: 6,
        useGrouping: true
      });
      this.numFmts.set(d, nf);
    }
    const clean = Math.abs(value) < 1e-12 ? 0 : value;
    return cleanSpaces(nf.format(clean));
  }

  dim(value: number | null): string {
    if (value === null) return '';
    return this.num(value, this.dimDec);
  }

  plain(value: number): string {
    return cleanSpaces(this.plainFmt.format(Math.abs(value) < 1e-12 ? 0 : value));
  }

  /** Of a percentage that multiplies: with one decimal, 1.25 % would not give the amount next to it. */
  rate(fraction: number): string {
    return `${this.plain(roundTo(fraction * 100, 4))} %`;
  }

  /** How much of something is done, or what part of the whole it is. */
  pct(fraction: number): string {
    const clean = Math.abs(fraction) < 0.0005 ? 0 : fraction * 100;
    return `${cleanSpaces(this.pctFmt.format(clean))} %`;
  }
}

/** Selects the top-level chapters requested by `chapterIds`, preserving document order. */
export function selectReportChapters(budget: Budget, chapterIds?: readonly string[]): BudgetItem[] {
  if (!chapterIds || chapterIds.length === 0) return [...budget.root.children];
  const wanted = new Set(chapterIds);
  return budget.root.children.filter((ch) => wanted.has(ch.id));
}

/**
 * Computes PEM, overheads, profit, PEC, discount, VAT and total for the selected chapters.
 * When all chapters are selected, returns the exact figures of `amounts` without re-summing.
 */
export function computeReportTotals(
  budget: Budget,
  amounts: BudgetAmounts,
  selectedChapters: readonly BudgetItem[]
): BudgetReportTotals {
  const d = budget.decimals.amount;
  const isFull =
    selectedChapters.length === budget.root.children.length &&
    selectedChapters.every((ch, i) => ch.id === budget.root.children[i]?.id);

  if (isFull) {
    return {
      pem: amounts.pem,
      overhead: amounts.overhead,
      profit: amounts.profit,
      pec: amounts.pec,
      discount: amounts.discount,
      net: roundTo(amounts.pec - amounts.discount, d),
      vat: amounts.vat,
      total: amounts.total
    };
  }

  const pem = roundTo(
    selectedChapters.reduce((sum, ch) => sum + (amounts.items.get(ch.id)?.amount ?? 0), 0),
    d
  );
  const part = (amount: number, pct: number) => roundTo((amount * pct) / 100, d);
  const overhead = part(pem, budget.rates.overhead);
  const profit = part(pem, budget.rates.profit);
  const pec = roundTo(pem + overhead + profit, d);
  const discount = part(pec, budget.rates.discount);
  const net = roundTo(pec - discount, d);
  const vat = part(net, budget.rates.vat);
  const total = roundTo(net + vat, d);
  return { pem, overhead, profit, pec, discount, net, vat, total };
}

function classifyConceptType(concept: Concept | undefined, isPercent: boolean): ResourceCategory {
  if (isPercent) return 'percent';
  const raw = (concept?.type ?? '').trim();
  if (raw === '1') return 'labour';
  if (raw === '2') return 'machinery';
  if (raw === '3') return 'materials';
  return 'other';
}

const CATEGORY_ORDER: Record<ResourceCategory, number> = {
  labour: 1,
  machinery: 2,
  materials: 3,
  other: 4,
  percent: 5
};

/**
 * Recursively expands all broken-down items in `selectedChapters` into leaf resources
 * with their total quantities and direct cost amounts.
 */
export function collectBudgetResources(
  budget: Budget,
  amounts: BudgetAmounts,
  chapterIds?: readonly string[]
): BudgetResourcesSummary {
  const selectedChapters = selectReportChapters(budget, chapterIds);
  const breakdownCache = new Map<string, BreakdownAmount[]>();
  const getBreakdown = (key: string): BreakdownAmount[] => {
    let cached = breakdownCache.get(key);
    if (!cached) {
      cached = breakdownAmounts(budget, key).lines;
      breakdownCache.set(key, cached);
    }
    return cached;
  };

  interface Acc {
    code: string;
    unit: string;
    summary: string;
    category: ResourceCategory;
    unitPrice: number;
    totalQuantity: number;
    totalAmount: number;
    isPercent: boolean;
  }

  const accMap = new Map<string, Acc>();
  let itemsWithoutBreakdown = 0;
  let percentItemCount = 0;

  const expand = (conceptKey: string, multiplier: number, visited: Set<string>): void => {
    const lines = getBreakdown(conceptKey);
    for (const line of lines) {
      const code = line.line.code;
      const concept = conceptOf(budget, code);
      if (line.percent) {
        const key = `%:${code}`;
        const addAmt = multiplier * line.amount;
        const existing = accMap.get(key);
        if (existing) {
          existing.totalAmount += addAmt;
        } else {
          accMap.set(key, {
            code: concept?.code ?? code,
            unit: concept?.unit || '%',
            summary: titleOf(budget, code) || code,
            category: 'percent',
            unitPrice: 0,
            totalQuantity: 0,
            totalAmount: addAmt,
            isPercent: true
          });
        }
        continue;
      }

      const subQty = multiplier * line.quantity;
      if (concept && concept.breakdown.length > 0 && !visited.has(code)) {
        visited.add(code);
        expand(code, subQty, visited);
        visited.delete(code);
        continue;
      }

      const existing = accMap.get(code);
      if (existing) {
        existing.totalQuantity += subQty;
        existing.totalAmount += multiplier * line.amount;
      } else {
        accMap.set(code, {
          code: concept?.code ?? code,
          unit: concept?.unit ?? '',
          summary: titleOf(budget, code) || code,
          category: classifyConceptType(concept, false),
          unitPrice: line.price,
          totalQuantity: subQty,
          totalAmount: multiplier * line.amount,
          isPercent: false
        });
      }
    }
  };

  // Iterative DFS over selected chapters.
  const stack: BudgetItem[] = [];
  for (let i = selectedChapters.length - 1; i >= 0; i--) stack.push(selectedChapters[i]);
  const visited = new Set<string>();

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.chapter) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
      continue;
    }
    if (amounts.percentItems.has(node.id)) {
      percentItemCount++;
      continue;
    }
    const concept = conceptOf(budget, node.concept);
    if (!concept || concept.breakdown.length === 0) {
      itemsWithoutBreakdown++;
      continue;
    }
    if (node.quantity === 0) continue;
    visited.clear();
    visited.add(node.concept);
    expand(node.concept, node.quantity, visited);
  }

  const amtDec = budget.decimals.amount;
  const qtyDec = Math.max(Math.abs(budget.decimals.quantity), Math.abs(budget.decimals.yield));
  const resources: AggregatedResource[] = [];
  let totalDirectCost = 0;

  for (const acc of accMap.values()) {
    const totalQuantity = acc.isPercent ? 0 : roundTo(acc.totalQuantity, qtyDec);
    const totalAmount = roundTo(acc.totalAmount, amtDec);
    totalDirectCost += totalAmount;
    resources.push({
      code: acc.code,
      unit: acc.unit,
      summary: acc.summary,
      category: acc.category,
      unitPrice: acc.unitPrice,
      totalQuantity,
      totalAmount,
      isPercent: acc.isPercent
    });
  }

  resources.sort(
    (a, b) => CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] || a.code.localeCompare(b.code)
  );

  return {
    resources,
    totalDirectCost: roundTo(totalDirectCost, amtDec),
    itemsWithoutBreakdown,
    percentItemCount
  };
}

/** Category breakdown for Cuadro de Precios nº 2. */
interface PriceTable2Breakdown {
  labour: number;
  machinery: number;
  materials: number;
  other: number;
  percent: number;
  direct: number;
  indirect: number;
  unitPrice: number;
  hasBreakdown: boolean;
  writtenDiffers: boolean;
}

function summarizePriceTable2(
  budget: Budget,
  amounts: BudgetAmounts,
  item: BudgetItem,
  breakdownCache: Map<string, { lines: BreakdownAmount[]; direct: number }>
): PriceTable2Breakdown {
  const unitPrice = amounts.items.get(item.id)?.price ?? 0;
  const concept = conceptOf(budget, item.concept);
  if (!concept || concept.breakdown.length === 0) {
    return {
      labour: 0,
      machinery: 0,
      materials: 0,
      other: 0,
      percent: 0,
      direct: unitPrice,
      indirect: 0,
      unitPrice,
      hasBreakdown: false,
      writtenDiffers: false
    };
  }
  let bd = breakdownCache.get(item.concept);
  if (!bd) {
    bd = breakdownAmounts(budget, item.concept);
    breakdownCache.set(item.concept, bd);
  }
  let labour = 0;
  let machinery = 0;
  let materials = 0;
  let other = 0;
  let percent = 0;
  for (const line of bd.lines) {
    const cat = classifyConceptType(conceptOf(budget, line.line.code), line.percent);
    if (cat === 'labour') labour += line.amount;
    else if (cat === 'machinery') machinery += line.amount;
    else if (cat === 'materials') materials += line.amount;
    else if (cat === 'percent') percent += line.amount;
    else other += line.amount;
  }
  const d = budget.decimals.breakdownAmount;
  const direct = bd.direct;
  const indirect = amounts.basis.addIndirect ? roundTo((direct * budget.rates.indirect) / 100, d) : 0;
  const fromBreakdownTotal = roundTo(direct + indirect, budget.decimals.itemPrice);
  const writtenDiffers =
    amounts.basis.from === 'written' && Math.abs(fromBreakdownTotal - unitPrice) > 0.011;

  return {
    labour: roundTo(labour, d),
    machinery: roundTo(machinery, d),
    materials: roundTo(materials, d),
    other: roundTo(other, d),
    percent: roundTo(percent, d),
    direct,
    indirect,
    unitPrice,
    hasBreakdown: true,
    writtenDiffers
  };
}

interface FlatNode {
  item: BudgetItem;
  depth: number;
}

function flattenChapters(chapters: readonly BudgetItem[]): { nodes: FlatNode[]; leafCount: number } {
  const nodes: FlatNode[] = [];
  let leafCount = 0;
  const stack: FlatNode[] = [];
  for (let i = chapters.length - 1; i >= 0; i--) stack.push({ item: chapters[i], depth: 0 });
  while (stack.length > 0) {
    const cur = stack.pop()!;
    nodes.push(cur);
    if (cur.item.chapter) {
      for (let i = cur.item.children.length - 1; i >= 0; i--) {
        stack.push({ item: cur.item.children[i], depth: cur.depth + 1 });
      }
    } else {
      leafCount++;
    }
  }
  return { nodes, leafCount };
}

interface ColumnDef {
  label: string;
  widthMm: number;
  align: 'left' | 'right';
  hidden?: boolean;
}

/** White, or the dark ink over a colour where white could not be read. */
function inkOver(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? PALETTE.ink : PALETTE.headerInk;
}

interface ResolvedCol {
  label: string;
  x: number;
  w: number;
  align: 'left' | 'right';
}

function cellText(
  col: Pick<ResolvedCol, 'x' | 'w'>,
  offsetX: number,
  y: number,
  content: string,
  fontSizeMm: number,
  fill: string = PALETTE.ink,
  opts?: { bold?: boolean; italic?: boolean }
): string {
  if (col.w <= 0) return '';
  return textEl(col.x + offsetX, y, truncateText(content, Math.max(0, col.w - offsetX - 0.6), fontSizeMm, Boolean(opts?.bold)), fontSizeMm, fill, opts);
}

/** Under this, in millimetres, nobody reads it on paper. */
const SMALLEST = 1.4;

/** A code, whole: two that are cut may look the same. It is written smaller where it has no room. */
function codeText(x: number, y: number, code: string, width: number, fontSizeMm: number, fill: string, opts?: { bold?: boolean }): string {
  const isBold = Boolean(opts?.bold);
  const wide = textWidthMm(code, fontSizeMm, isBold);
  const size = wide > width ? Math.max(SMALLEST, Math.floor((fontSizeMm * width * 100) / wide) / 100) : fontSizeMm;
  return textEl(x, y, truncateText(code, width, size, isBold), size, fill, opts);
}

const codeCell = (col: Pick<ResolvedCol, 'x' | 'w'>, offsetX: number, y: number, code: string, fontSizeMm: number, fill: string, opts?: { bold?: boolean }): string =>
  col.w <= 0 ? '' : codeText(col.x + offsetX, y, code, Math.max(0, col.w - offsetX - 0.6), fontSizeMm, fill, opts);

function cellRightText(
  col: Pick<ResolvedCol, 'x' | 'w'>,
  insetRight: number,
  y: number,
  content: string,
  fontSizeMm: number,
  fill: string = PALETTE.ink,
  opts?: { bold?: boolean; italic?: boolean }
): string {
  if (col.w <= 0) return '';
  return rightTextEl(col.x + col.w - insetRight, y, content, fontSizeMm, fill, opts);
}

interface CarryState {
  enabled: boolean;
  /** Formatted values keyed by column index (right-aligned). */
  renderCells: (yBaseline: number, cols: readonly { x: number; w: number; align: 'left' | 'right' }[], label: string) => string[];
}

const PAGE_TOTAL_TOKEN = '{{TOTAL_PAGES}}';

/**
 * Stateful multi-page SVG document builder matching `ganttPrint.ts` conventions
 * (paper mm viewBox, whitelisted SVG tags only, no `<rect>`).
 */
class ReportPaginator {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly pad = 2.0;
  readonly contentW: number;
  readonly headerH: number;
  readonly colHeaderH = 6.2;
  readonly carryRowH = 5.4;
  readonly footerH: number;
  readonly bodyTop: number;
  readonly bodyBottom: number;
  readonly accent: string;

  private readonly reportTitle: string;
  private readonly projectTitle: string;
  private readonly authorText: string;
  private readonly dateText: string;
  private readonly strings: ReportStrings;
  private readonly maxPages: number;
  private readonly template: ReportTemplate | null;
  private cols: ResolvedCol[] = [];
  private carry: CarryState | null = null;

  private currentEls: string[] = [];
  private cursorY = 0;
  private hasBodyContent = false;
  readonly pages: string[] = [];
  truncated = false;

  constructor(
    paper: ReportPaper,
    orientation: ReportOrientation,
    reportTitle: string,
    header: BudgetReportHeader | undefined,
    strings: ReportStrings,
    maxPages?: number,
    template?: ReportTemplate | null
  ) {
    const dim = PRINTABLE_MM[paper][orientation];
    this.widthMm = dim.widthMm;
    this.heightMm = dim.heightMm;
    this.contentW = this.widthMm - 2 * this.pad;
    this.template = template ?? null;
    this.accent = this.template?.accentColor || PALETTE.accent;
    const hasSubtitle = Boolean(this.template?.header.subtitle.trim());
    this.headerH = hasSubtitle ? 17.5 : 14.5;
    this.footerH = hasCustomFooter(this.template) ? 5.8 : 0;
    this.bodyTop = this.headerH + this.colHeaderH;
    this.bodyBottom = this.heightMm - this.pad - this.footerH;
    this.reportTitle = reportTitle;
    this.projectTitle = (header?.project ?? '').trim();
    this.authorText = (header?.author ?? '').trim();
    this.dateText = (header?.date ?? '').trim();
    this.strings = strings;
    this.maxPages = maxPages && maxPages > 0 ? maxPages : Number.POSITIVE_INFINITY;
  }

  setColumns(defs: readonly ColumnDef[], carry?: CarryState | null): void {
    const visibleRequested = defs.reduce((s, c) => s + (c.hidden ? 0 : c.widthMm), 0);
    const scale = visibleRequested > 0 ? this.contentW / visibleRequested : 1;
    let x = this.pad;
    this.cols = defs.map((d) => {
      const w = d.hidden ? 0 : d.widthMm * scale;
      const col = { label: d.label, x, w, align: d.align };
      x += w;
      return col;
    });
    this.carry = carry ?? null;
  }

  get columns(): readonly ResolvedCol[] {
    return this.cols;
  }

  get y(): number {
    return this.cursorY;
  }

  get effectiveBottom(): number {
    return this.carry?.enabled ? this.bodyBottom - this.carryRowH : this.bodyBottom;
  }

  get remainingHeight(): number {
    return Math.max(0, this.effectiveBottom - this.cursorY);
  }

  get canContinue(): boolean {
    return !this.truncated;
  }

  startFirstPage(): void {
    this.openPage(false);
    const intro = this.template?.texts.introText.trim();
    if (intro && this.canContinue) {
      const lines = wrapText(intro, this.contentW - 2.4, 2.25);
      if (lines.length > 0) {
        this.advance(1.2);
        emitPaginatedLines(this, lines, this.pad + 1.2, 2.25, 3.3, PALETTE.ink, { bottomGap: 1.8 });
      }
    }
  }

  /** Ensures `heightMm` fits on the current page; if not, flushes with carried-over sum and starts a new page. */
  ensureSpace(heightMm: number): boolean {
    if (this.truncated) return false;
    if (this.currentEls.length === 0) {
      this.openPage(false);
    }
    if (this.cursorY + heightMm <= this.effectiveBottom + 1e-6) return true;
    if (!this.hasBodyContent) return true;
    return this.nextPage(true);
  }

  /** Starts a fresh page (e.g. for a separate summary block). */
  nextPage(emitCarry: boolean): boolean {
    if (this.truncated) return false;
    if (this.currentEls.length > 0) {
      if (emitCarry && this.carry?.enabled) {
        this.emitCarryRow(this.strings.doc.carriedForward, this.bodyBottom - this.carryRowH);
      }
      this.flushCurrentPage();
    }
    if (this.pages.length >= this.maxPages) {
      this.truncated = true;
      return false;
    }
    this.openPage(emitCarry);
    return true;
  }

  push(el: string): void {
    if (this.truncated) return;
    if (this.currentEls.length === 0) this.openPage(false);
    this.currentEls.push(el);
  }

  advance(dy: number): void {
    this.cursorY += dy;
    this.hasBodyContent = true;
  }

  disableCarry(): void {
    if (this.carry) this.carry.enabled = false;
  }

  enableCarry(): void {
    if (this.carry) this.carry.enabled = true;
  }

  finish(): string[] {
    if (!this.truncated && this.currentEls.length > 0) {
      this.emitClosingAndSignatures();
    }
    if (!this.truncated && this.currentEls.length > 0) {
      this.flushCurrentPage();
    }
    if (this.pages.length === 0) {
      this.openPage(false);
      this.push(textEl(this.pad + 2, this.cursorY + 6, this.strings.doc.emptyContent, 2.8, PALETTE.inkMuted));
      this.emitClosingAndSignatures();
      this.flushCurrentPage();
    }
    const totalLabel = this.truncated ? `${this.pages.length}+` : String(this.pages.length);
    return this.pages.map((svg) => svg.replaceAll(PAGE_TOTAL_TOKEN, totalLabel));
  }

  private emitClosingAndSignatures(): void {
    const tpl = this.template;
    if (!tpl || this.truncated) return;
    const closing = tpl.texts.closingText.trim();
    const sigLeft = tpl.texts.signatureLeft.trim();
    const sigRight = tpl.texts.signatureRight.trim();
    if (!closing && !sigLeft && !sigRight) return;

    this.disableCarry();
    if (closing) {
      const lines = wrapText(closing, this.contentW - 2.4, 2.25);
      if (lines.length > 0) {
        if (this.remainingHeight >= 3.0) this.advance(2.5);
        emitPaginatedLines(this, lines, this.pad + 1.2, 2.25, 3.3, PALETTE.ink, { bottomGap: 2.0 });
      }
    }

    if ((sigLeft || sigRight) && this.canContinue) {
      const sigBlockH = 18.0;
      if (this.ensureSpace(sigBlockH)) {
        const lineY = this.cursorY + 12.0;
        const halfW = Math.min(68, (this.contentW - 14) / 2);
        if (sigLeft) {
          const lx = this.pad + 4;
          this.push(lineEl(lx, lineY, lx + halfW, lineY, PALETTE.border, 0.25));
          this.push(textEl(lx, lineY + 3.4, truncateText(sigLeft, halfW, 2.15), 2.15, PALETTE.inkMuted));
        }
        if (sigRight) {
          const rx = this.widthMm - this.pad - 4 - halfW;
          this.push(lineEl(rx, lineY, rx + halfW, lineY, PALETTE.border, 0.25));
          this.push(textEl(rx, lineY + 3.4, truncateText(sigRight, halfW, 2.15), 2.15, PALETTE.inkMuted));
        }
        this.advance(sigBlockH);
      }
    }
  }

  private openPage(withBroughtForward: boolean): void {
    const pageNum = this.pages.length + 1;
    const el: string[] = [];
    el.push(boxPoly(0, 0, this.widthMm, this.heightMm, PALETTE.bg));

    const tpl = this.template;
    const logo = tpl?.logo ?? null;
    const subtitle = tpl?.header.subtitle.trim() ?? '';
    const rightNote = tpl?.header.rightNote.trim() ?? '';
    const showAuthor = tpl ? tpl.header.showAuthor : true;
    const showDate = tpl ? tpl.header.showDate : true;
    const showPageNumbers = tpl ? tpl.header.showPageNumbers : true;

    let leftStartX = this.pad;
    let rightEndX = this.widthMm - this.pad;

    if (logo && logo.width > 0 && logo.height > 0) {
      const maxH = subtitle ? 13.0 : 10.2;
      const maxW = Math.min(36, this.contentW * 0.22);
      const ratio = logo.width / logo.height;
      let drawW = maxH * ratio;
      let drawH = maxH;
      if (drawW > maxW) {
        drawW = maxW;
        drawH = drawW / ratio;
      }
      const logoY = 1.0 + (maxH - drawH) / 2;
      const logoX = logo.position === 'right' ? this.widthMm - this.pad - drawW : this.pad;
      el.push(
        `<image x="${fmtCoord(logoX)}" y="${fmtCoord(logoY)}" width="${fmtCoord(drawW)}" height="${fmtCoord(drawH)}" href="${escapeXml(logo.dataUrl)}"/>`
      );
      if (logo.position === 'left') leftStartX = this.pad + drawW + 2.5;
      else rightEndX = this.widthMm - this.pad - drawW - 2.5;
    }

    // Running page header
    const leftTitle = this.projectTitle || this.reportTitle;
    const availHeaderW = Math.max(40, rightEndX - leftStartX);
    const maxTitleW = availHeaderW * 0.65;
    el.push(textEl(leftStartX, 4.6, truncateText(leftTitle, maxTitleW, 3.6, true), 3.6, PALETTE.ink, { bold: true }));
    el.push(textEl(leftStartX, 9.2, truncateText(this.reportTitle, maxTitleW, 2.7), 2.7, this.accent, { bold: true }));
    if (subtitle) {
      el.push(textEl(leftStartX, 13.2, truncateText(subtitle, maxTitleW, 2.15), 2.15, PALETTE.inkMuted));
    }

    if (showPageNumbers) {
      const pageLabel = this.strings.doc.pageOf
        .replace('{page}', String(pageNum))
        .replace('{total}', PAGE_TOTAL_TOKEN);
      el.push(rightTextEl(rightEndX, 4.6, pageLabel, 2.6, PALETTE.ink, { bold: true }));
    }

    const metaParts: string[] = [];
    if (showAuthor && this.authorText) metaParts.push(this.strings.doc.authorPrefix.replace('{author}', this.authorText));
    if (showDate && this.dateText) metaParts.push(this.strings.doc.datePrefix.replace('{date}', this.dateText));
    if (metaParts.length > 0) {
      el.push(
        rightTextEl(
          rightEndX,
          9.2,
          truncateText(metaParts.join('  |  '), availHeaderW * 0.55, 2.2),
          2.2,
          PALETTE.inkMuted
        )
      );
    }
    if (rightNote) {
      el.push(
        rightTextEl(
          rightEndX,
          subtitle ? 13.2 : 11.2,
          truncateText(rightNote, availHeaderW * 0.55, 2.05),
          2.05,
          PALETTE.inkMuted
        )
      );
    }

    const ruleY = this.headerH - 2.7;
    el.push(lineEl(this.pad, ruleY, this.widthMm - this.pad, ruleY, this.accent, 0.35));

    // Repeated table column header bar
    if (this.cols.length > 0) {
      const top = this.headerH;
      el.push(boxPoly(this.pad, top, this.contentW, this.colHeaderH, this.accent));
      const baseY = top + this.colHeaderH - 2.0;
      for (const col of this.cols) {
        if (col.w <= 0) continue;
        const label = truncateText(col.label, col.w - 1.6, 2.3, true);
        if (col.align === 'right') {
          el.push(rightTextEl(col.x + col.w - 0.8, baseY, label, 2.3, inkOver(this.accent), { bold: true }));
        } else {
          el.push(textEl(col.x + 0.8, baseY, label, 2.3, inkOver(this.accent), { bold: true }));
        }
      }
      this.cursorY = top + this.colHeaderH;
    } else {
      this.cursorY = ruleY + 1.2;
    }

    // Custom running footer (when template defines left/right footer text)
    if (this.footerH > 0 && tpl) {
      const interp = (raw: string) =>
        raw
          .replaceAll('{page}', String(pageNum))
          .replaceAll('{total}', PAGE_TOTAL_TOKEN)
          .replaceAll('{date}', () => this.dateText)
          .replaceAll('{project}', () => this.projectTitle);
      const footTop = this.heightMm - this.pad - this.footerH + 0.8;
      const footBase = this.heightMm - this.pad - 1.1;
      el.push(lineEl(this.pad, footTop, this.widthMm - this.pad, footTop, PALETTE.grid, 0.2));
      const fLeft = interp(tpl.footer.left.trim());
      const fRight = interp(tpl.footer.right.trim());
      if (fLeft) {
        el.push(textEl(this.pad + 0.6, footBase, truncateText(fLeft, this.contentW * 0.6, 2.0), 2.0, PALETTE.inkMuted));
      }
      if (fRight) {
        el.push(rightTextEl(this.widthMm - this.pad - 0.6, footBase, truncateText(fRight, this.contentW * 0.5, 2.0), 2.0, PALETTE.inkMuted));
      }
    }

    this.currentEls = el;
    this.hasBodyContent = false;

    if (withBroughtForward && this.carry?.enabled) {
      this.emitCarryRow(this.strings.doc.broughtForward, this.cursorY);
      this.cursorY += this.carryRowH;
    }
  }

  private emitCarryRow(label: string, topY: number): void {
    if (!this.carry) return;
    this.currentEls.push(boxPoly(this.pad, topY, this.contentW, this.carryRowH, PALETTE.carryBg, PALETTE.border, 0.18));
    const baseY = topY + this.carryRowH - 1.6;
    for (const part of this.carry.renderCells(baseY, this.cols, label)) {
      this.currentEls.push(part);
    }
  }

  private flushCurrentPage(): void {
    // Outer frame around the table body if columns exist
    if (this.cols.length > 0) {
      const bottomY = Math.min(this.bodyBottom, Math.max(this.bodyTop, this.cursorY));
      this.currentEls.push(
        lineEl(this.pad, bottomY, this.widthMm - this.pad, bottomY, PALETTE.border, 0.22)
      );
    }
    this.pages.push(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmtCoord(this.widthMm)} ${fmtCoord(this.heightMm)}" width="${fmtCoord(this.widthMm)}mm" height="${fmtCoord(this.heightMm)}mm" font-family="Helvetica, Arial, sans-serif">` +
        this.currentEls.join('') +
        '</svg>'
    );
    this.currentEls = [];
  }
}

/** The chapter at the top that an item is in, or was. */
const chapterOf = (row: CertificationItemRow): string => (row.gone ? originalId(row.itemId) : row.itemId).split('/')[0];

function reportKindTitle(kind: BudgetReportKind, strings: ReportStrings): string {
  switch (kind) {
    case 'measurements': return strings.reportMeasurements;
    case 'budget': return strings.reportBudget;
    case 'summary': return strings.reportSummary;
    case 'priceTable1': return strings.reportPriceTable1;
    case 'priceTable2': return strings.reportPriceTable2;
    case 'priceJustification': return strings.reportPriceJustification;
    case 'resources': return strings.reportResources;
    case 'certification': return strings.reportCertification;
    case 'costs': return strings.reportCosts;
    case 'changeOrders': return strings.reportChangeOrders;
    case 'specifications': return strings.reportSpecifications;
    case 'waste': return strings.reportWaste;
    case 'carbon': return strings.reportCarbon;
    case 'quality': return strings.reportQuality;
    case 'safety': return strings.reportSafety;
    case 'maintenance': return strings.reportMaintenance;
    case 'purchases': return strings.reportPurchases;
    case 'invoices': return strings.reportInvoices;
    case 'results': return strings.reportResults;
    case 'cashFlow': return strings.reportCashFlow;
    case 'accounting': return strings.reportAccounting;
  }
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Emits attached images (2-up thumbnails with captions) and file/BC3 reference notes for a concept (A7). */
function emitConceptAttachments(
  doc: ReportPaginator,
  conceptKey: string,
  options: BudgetReportOptions,
  strings: ReportStrings,
  startX: number
): void {
  if (options.includeAttachments === false || !doc.canContinue) return;
  const bucket = options.reportAttachments && Object.hasOwn(options.reportAttachments, conceptKey) ? options.reportAttachments[conceptKey] : undefined;
  if (!bucket) return;
  const { images, files, externalRefs } = bucket;
  if (images.length === 0 && files.length === 0 && externalRefs.length === 0) return;

  const availW = Math.max(40, doc.widthMm - doc.pad - startX);

  // 2-up image grid with aspect-ratio preservation
  if (images.length > 0) {
    const gap = 3.0;
    const slotW = images.length === 1 ? Math.min(72, availW) : Math.min(62, (availW - gap) / 2);
    const maxImgH = 34;
    for (let i = 0; i < images.length && doc.canContinue; i += 2) {
      const pair = images.slice(i, i + 2);
      const dims = pair.map((img) => {
        const ratio = img.widthPx > 0 && img.heightPx > 0 ? img.widthPx / img.heightPx : 4 / 3;
        let w = slotW;
        let h = w / ratio;
        if (h > maxImgH) {
          h = maxImgH;
          w = h * ratio;
        }
        return { img, w, h };
      });
      const maxH = Math.max(...dims.map((d) => d.h));
      const rowH = maxH + 4.4;
      if (!doc.ensureSpace(rowH + 1.0)) break;

      const topY = doc.y + 0.6;
      dims.forEach((d, idx) => {
        const x = startX + idx * (slotW + gap);
        doc.push(boxPoly(x, topY, d.w, d.h, PALETTE.bg, PALETTE.grid, 0.16));
        doc.push(
          `<image x="${fmtCoord(x)}" y="${fmtCoord(topY)}" width="${fmtCoord(d.w)}" height="${fmtCoord(d.h)}" href="${escapeXml(d.img.dataUrl)}"/>`
        );
        const cap = (d.img.caption || d.img.name).trim();
        doc.push(
          textEl(x, topY + d.h + 2.8, truncateText(cap, Math.max(d.w, slotW - 1), 1.85), 1.85, PALETTE.inkMuted, {
            italic: true
          })
        );
      });
      doc.advance(rowH + 0.6);
    }
  }

  // Attached non-image files and unlinked BC3 (~G/~F) references
  const fileLabels: string[] = [
    ...files.map((f) => `${f.name}${f.caption ? ` - ${f.caption}` : ''} (${formatByteSize(f.size)})`),
    ...externalRefs.map((r) => `${r.fileName}${r.description ? ` - ${r.description}` : ''} (${strings.doc.bc3ExternalTag})`)
  ];
  if (fileLabels.length > 0 && doc.canContinue) {
    const note = strings.doc.attachmentsPrefix.replace('{list}', fileLabels.join(', '));
    emitPaginatedLines(doc, wrapText(note, availW, 1.9), startX, 1.9, 2.7, PALETTE.inkMuted, {
      italic: true,
      bottomGap: 0.8
    });
  }
}

/** Emits a wrapped multi-line text block that safely paginates even if taller than a single page. */
function emitPaginatedLines(
  doc: ReportPaginator,
  lines: readonly string[],
  x: number,
  fontSizeMm: number,
  lineH: number,
  fill: string,
  opts?: { bold?: boolean; italic?: boolean; bottomGap?: number }
): void {
  if (lines.length === 0) return;
  let idx = 0;
  while (idx < lines.length && doc.canContinue) {
    const avail = doc.remainingHeight;
    const maxLinesHere = Math.floor(avail / lineH);
    if (maxLinesHere <= 0) {
      if (!doc.nextPage(true)) return;
      continue;
    }
    const take = Math.min(lines.length - idx, maxLinesHere);
    for (let i = 0; i < take; i++) {
      doc.push(textEl(x, doc.y + lineH * 0.78, lines[idx + i], fontSizeMm, fill, opts));
      doc.advance(lineH);
    }
    idx += take;
    if (idx < lines.length) {
      if (!doc.nextPage(true)) return;
    }
  }
  if (opts?.bottomGap && doc.remainingHeight >= opts.bottomGap) {
    doc.advance(opts.bottomGap);
  }
}

/** Renders the PEM -> Overheads -> Profit -> PEC -> Discount -> VAT -> Total block + total in words. */
function emitTotalsBlock(
  doc: ReportPaginator,
  budget: Budget,
  amounts: BudgetAmounts,
  totals: BudgetReportTotals,
  fmt: ReportFormatter,
  strings: ReportStrings,
  locale: string,
  showWords: boolean,
  wordsTemplate?: string
): void {
  doc.disableCarry();
  const rows: Array<{ label: string; value: string; bold?: boolean; highlight?: boolean }> = [
    { label: strings.doc.pem, value: fmt.money(totals.pem), bold: true }
  ];
  if (totals.overhead !== 0 || budget.rates.overhead !== 0) {
    rows.push({
      label: strings.doc.overhead.replace('{rate}', fmt.plain(budget.rates.overhead)),
      value: fmt.money(totals.overhead)
    });
  }
  if (totals.profit !== 0 || budget.rates.profit !== 0) {
    rows.push({
      label: strings.doc.profit.replace('{rate}', fmt.plain(budget.rates.profit)),
      value: fmt.money(totals.profit)
    });
  }
  if (totals.pec !== totals.pem) {
    rows.push({ label: strings.doc.pec, value: fmt.money(totals.pec), bold: true });
  }
  if (totals.discount !== 0 || budget.rates.discount !== 0) {
    rows.push({
      label: strings.doc.discount.replace('{rate}', fmt.plain(budget.rates.discount)),
      value: fmt.money(-totals.discount)
    });
    rows.push({ label: strings.doc.netAfterDiscount, value: fmt.money(totals.net), bold: true });
  }
  if (totals.vat !== 0 || budget.rates.vat !== 0) {
    rows.push({
      label: strings.doc.vat.replace('{rate}', fmt.plain(budget.rates.vat)),
      value: fmt.money(totals.vat)
    });
  }
  rows.push({ label: strings.doc.grandTotal, value: fmt.money(totals.total), bold: true, highlight: true });

  const rowH = 5.4;
  const blockH = rows.length * rowH + 6;
  if (!doc.ensureSpace(blockH)) return;
  doc.advance(2.5);

  const boxW = Math.min(doc.contentW, 130);
  const boxX = doc.widthMm - doc.pad - boxW;

  for (const r of rows) {
    const bg = r.highlight ? PALETTE.totalBg : r.bold ? PALETTE.subChapterBg : PALETTE.bg;
    doc.push(boxPoly(boxX, doc.y, boxW, rowH, bg, PALETTE.grid, 0.16));
    doc.push(
      textEl(
        boxX + 1.5,
        doc.y + rowH - 1.6,
        truncateText(r.label, boxW - 36, 2.4, Boolean(r.bold)),
        2.4,
        PALETTE.ink,
        { bold: Boolean(r.bold) }
      )
    );
    doc.push(
      rightTextEl(boxX + boxW - 1.5, doc.y + rowH - 1.6, r.value, 2.4, PALETTE.ink, { bold: Boolean(r.bold) })
    );
    doc.advance(rowH);
  }

  if (!amounts.agrees && amounts.stated !== null) {
    const warnText = strings.doc.statedDisagrees
      .replace('{stated}', fmt.money(amounts.stated))
      .replace('{sum}', fmt.money(amounts.pem));
    const warnLines = wrapText(warnText, doc.contentW - 2, 2.2);
    doc.advance(1.5);
    emitPaginatedLines(doc, warnLines, doc.pad + 1, 2.2, 3.2, PALETTE.warnInk, { bold: true });
  }

  if (showWords) {
    const words = amountInWords(totals.total, {
      currency: budget.currency,
      decimals: budget.decimals.amount,
      locale
    });
    const sentence = (wordsTemplate ?? strings.doc.totalInWords).replace('{words}', words.toUpperCase());
    const lines = wrapText(sentence, doc.contentW - 2, 2.3, true);
    doc.advance(2.5);
    emitPaginatedLines(doc, lines, doc.pad + 1, 2.3, 3.5, PALETTE.ink, { bold: true });
  }
}

/**
 * Generates paginated SVG sheets (one per PDF page, in paper mm) for any of the 8 budget reports.
 * Pure domain module with zero UI/DOM dependencies; feed `result.pages` to `svgsToPdf` for PDF output.
 */
export function budgetReportToSvgPages(
  budget: Budget,
  amounts: BudgetAmounts,
  options: BudgetReportOptions
): BudgetReportResult {
  const strings = reportStringsFor(options.locale);
  const fmt = new ReportFormatter(budget, options.locale);
  const selectedChapters = selectReportChapters(budget, options.chapterIds);
  const totals = computeReportTotals(budget, amounts, selectedChapters);
  const tpl = options.template ?? null;
  const tplCols = tpl?.columns;
  const colLabel = (key: ReportColumnKey, fallback: string): string =>
    tpl?.columnLabels[key]?.trim() || fallback;
  const showCol = (key: keyof NonNullable<typeof tplCols>): boolean =>
    tplCols ? tplCols[key] : true;

  const includeLongText = options.includeLongText !== false && showCol('showLongText');
  const includeMeasurementLines =
    options.includeMeasurementLines !== false && showCol('showMeasurementLines');
  const showPriceInWords = showCol('showPriceInWords');

  const projectTitle =
    (options.header?.project ?? '').trim() ||
    budget.header.title ||
    titleOf(budget, budget.root.concept) ||
    budget.root.code;
  const defaultReportTitle =
    options.kind === 'certification' && options.certification
      ? strings.doc.certHeader
          .replace('{number}', String(options.certification.number))
          .replace('{date}', options.certification.date)
      : reportKindTitle(options.kind, strings);
  const reportTitle = tpl?.texts.titleOverride.trim() || defaultReportTitle;
  const accent = tpl?.accentColor || DEFAULT_ACCENT_COLOR;

  const doc = new ReportPaginator(
    options.paper,
    options.orientation,
    reportTitle,
    { ...options.header, project: projectTitle },
    strings,
    options.maxPages,
    tpl
  );

  // --- 0A-sexies. OPERATION & MAINTENANCE MANUAL (C6) ----------------------
  if (options.kind === 'maintenance') {
    const summary = options.maintenanceSummary ?? evaluateMaintenancePlan({ budget, amounts });
    const ms = maintenanceLocaleFor(options.locale);
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();
    if (summary.hasEstimated && doc.ensureSpace(6.5)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.8, '#fff7ed', PALETTE.warnInk, 0.2));
      doc.push(textEl(doc.pad + 1.5, doc.y + 3.9, truncateText(ms.estimatedNote, doc.contentW - 3, 1.9), 1.9, PALETTE.warnInk, { bold: true }));
      doc.advance(7.0);
    }

    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 4;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [ms.labelAnnualCost, `${fmt.money(summary.annualAvgCost)} (${fmt.num(summary.annualShareOfPemPct, 2)}%)`],
        [catalogueOf(options.locale).costTools.maintenance.kpiHorizon.replace('{years}', String(summary.meta.horizonYears)), fmt.money(summary.totalHorizonCost)],
        [ms.labelCoverage, `${summary.coveredGuids.length}`],
        [ms.labelHandover, summary.meta.handoverDate || '-']
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.3), 2.3, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    if (doc.canContinue && doc.ensureSpace(14)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, section(1, ms.secPlan), 2.4, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const colW = [16, 28, doc.contentW - 16 - 28 - 18 - 22 - 12 - 22, 18, 22, 12, 22];
      const xs: number[] = [];
      let cx = doc.pad;
      for (const cw of colW) { xs.push(cx); cx += cw; }
      if (doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, ms.colCode, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.7, ms.colSystem, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[2] + 1, doc.y + 3.7, ms.colTitle, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[3] + 1, doc.y + 3.7, ms.colFrequency, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[4] + 1, doc.y + 3.7, ms.colResponsible, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, ms.colElements, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, ms.colHorizonCost, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(5.4);
      }
      for (const row of summary.tasks) {
        const title = wrapText(row.task.title, colW[2] - 2, 1.9);
        const rowH = 4.8 + Math.max(0, title.length - 1) * 2.6;
        if (!doc.canContinue || !doc.ensureSpace(rowH)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(codeText(xs[0] + 1, doc.y + 3.3, row.task.code, colW[0] - 2, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.3, truncateText(ms.systems[row.task.system], colW[1] - 2, 1.85), 1.85, PALETTE.inkMuted));
        title.forEach((line, at) => doc.push(textEl(xs[2] + 1, doc.y + 3.3 + at * 2.6, line, 1.9, PALETTE.ink)));
        doc.push(textEl(xs[3] + 1, doc.y + 3.3, truncateText(ms.everyMonths.replace('{months}', String(row.task.frequencyMonths)), colW[3] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(xs[4] + 1, doc.y + 3.3, truncateText(ms.roles[row.task.responsible], colW[4] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.3, String(row.resolvedGuids.length), 1.9, PALETTE.ink));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.3, fmt.money(row.horizonCost), 1.9, PALETTE.ink, { bold: true }));
        doc.advance(rowH);
      }
      if (doc.canContinue && doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.totalBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, ms.totalLabel, 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, fmt.money(summary.totalHorizonCost), 2.1, PALETTE.ink, { bold: true }));
        doc.advance(7.4);
      }
    }

    if (doc.canContinue && summary.byYear.length > 0 && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, section(2, ms.secCalendar), 2.4, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      for (const y of summary.byYear) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        const yrLabel = `${ms.yearPrefix} ${y.yearIndex}${y.calendarYear ? ` (${y.calendarYear})` : ''}`;
        const line = `${yrLabel}: ${ms.colOperations}: ${y.operationCount} · ${fmt.money(y.totalCost)}${y.taskCodes.length ? ` — ${y.taskCodes.join(', ')}` : ''}`;
        emitPaginatedLines(doc, wrapText(line, doc.contentW - 2, 1.95), doc.pad + 1, 1.95, 3.0, PALETTE.ink);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: summary.tasks.length, totals };
  }

  // --- 0A-septies. REAL COST & PROFIT REPORT (B5) --------------------------
  if (options.kind === 'results') {
    const certList = options.certifications ?? (options.certification ? [options.certification] : []);
    const res = workResults({ budget, amounts }, certList);
    const rootRes = res.items.get(budget.root.id);
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();
    if (doc.ensureSpace(6.2)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.5, '#fff7ed', PALETTE.warnInk, 0.2));
      doc.push(textEl(doc.pad + 1.5, doc.y + 3.7, truncateText(strings.doc.internalOnlyNotice, doc.contentW - 3, 1.9), 1.9, PALETTE.warnInk, { bold: true }));
      doc.advance(6.6);
    }
    if (rootRes && rootRes.missing > 0 && doc.ensureSpace(6.2)) {
      const msg = strings.doc.resultsMissingNotice.replace('{count}', String(rootRes.missing));
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.5, '#fef2f2', PALETTE.warnInk, 0.2));
      doc.push(textEl(doc.pad + 1.5, doc.y + 3.7, truncateText(msg, doc.contentW - 3, 1.95), 1.95, PALETTE.warnInk, { bold: true }));
      doc.advance(6.6);
    }

    const kpiH = 12;
    if (rootRes && doc.ensureSpace(kpiH + 4)) {
      const colsK = 4;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const profitEnd = rootRes.final !== null ? roundTo(res.charged.end - rootRes.final, budget.decimals.amount) : null;
      const kpis: Array<[string, string]> = [
        [strings.doc.resultsColPlanned, rootRes.planned !== null ? fmt.money(rootRes.planned) : '-'],
        [strings.doc.resultsColSpent, fmt.money(rootRes.spent)],
        [strings.doc.resultsColFinal, rootRes.final !== null ? fmt.money(rootRes.final) : '-'],
        [strings.doc.resultsColProfit, profitEnd !== null ? fmt.money(profitEnd) : '-']
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.3), 2.3, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    const colW = [18, doc.contentW - 18 - 22 - 22 - 22 - 22 - 22, 22, 22, 22, 22, 22];
    const xs: number[] = [];
    let cx = doc.pad;
    for (const cw of colW) { xs.push(cx); cx += cw; }
    if (doc.ensureSpace(5.4)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, accent));
      doc.push(textEl(xs[0] + 1, doc.y + 3.7, strings.doc.colCode, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(textEl(xs[1] + 1, doc.y + 3.7, strings.doc.colDescription, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.7, strings.doc.resultsColPlanned, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.7, strings.doc.resultsColSpent, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, strings.doc.resultsColFinal, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, strings.doc.resultsColDev, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, strings.doc.resultsColSale, 2.0, PALETTE.headerInk, { bold: true }));
      doc.advance(5.4);
    }

    let rendered = 0;
    const visitResult = (item: BudgetItem, depth: number) => {
      if (!doc.canContinue) return;
      const r = res.items.get(item.id);
      if (!r) return;
      if (!doc.ensureSpace(4.8)) return;
      rendered++;
      const missingMark = r.missing > 0 ? ` [${strings.doc.resultsMissingTag.replace('{count}', String(r.missing))}]` : '';
      const bg = item.chapter ? PALETTE.subChapterBg : PALETTE.bg;
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, bg, PALETTE.gridLight, 0.14));
      doc.push(codeText(xs[0] + 1 + Math.min(depth, 3) * 1.5, doc.y + 3.3, item.code, colW[0] - 2, 1.9, PALETTE.ink, { bold: item.chapter }));
      doc.push(textEl(xs[1] + 1, doc.y + 3.3, truncateText(`${titleOf(budget, item.concept)}${missingMark}`, colW[1] - 2, 1.9), 1.9, r.missing > 0 ? PALETTE.warnInk : PALETTE.ink, { bold: item.chapter }));
      doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.3, r.planned !== null ? fmt.money(r.planned) : '-', 1.9, PALETTE.ink));
      doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.3, fmt.money(r.spent), 1.9, PALETTE.ink));
      doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.3, r.final !== null ? fmt.money(r.final) : '-', 1.9, PALETTE.ink));
      doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.3, r.overEnd !== null ? fmt.money(r.overEnd) : '-', 1.9, (r.overEnd ?? 0) > 0 ? PALETTE.warnInk : PALETTE.ink));
      doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.3, fmt.money(r.knownSale), 1.9, PALETTE.ink));
      doc.advance(4.8);
      for (const ch of item.children) visitResult(ch, depth + 1);
    };
    for (const ch of selectedChapters) visitResult(ch, 0);

    if (doc.canContinue && (res.unassigned.spent !== 0 || res.unassigned.left !== 0) && doc.ensureSpace(6.0)) {
      doc.advance(1.5);
      const uLine = `${strings.doc.resultsUnassigned}: ${strings.doc.resultsColSpent} ${fmt.money(res.unassigned.spent)} · ${strings.doc.resultsLeft} ${fmt.money(res.unassigned.left)}`;
      emitPaginatedLines(doc, wrapText(uLine, doc.contentW - 2, 1.95), doc.pad + 1, 1.95, 3.0, PALETTE.inkMuted, { italic: true });
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: rendered, totals };
  }

  // --- 0A-octies. CASH FLOW REPORT (B6) ------------------------------------
  if (options.kind === 'cashFlow') {
    const certList = options.certifications ?? (options.certification ? [options.certification] : []);
    const today = (options.header?.date ?? '').trim() || new Date().toISOString().slice(0, 10);
    const cf = cashFlow({ budget, amounts }, certList, { today, plan: options.planMonths ?? null, forecast: true });
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();
    if (doc.ensureSpace(6.2)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.5, '#fff7ed', PALETTE.warnInk, 0.2));
      doc.push(textEl(doc.pad + 1.5, doc.y + 3.7, truncateText(strings.doc.internalOnlyNotice, doc.contentW - 3, 1.9), 1.9, PALETTE.warnInk, { bold: true }));
      doc.advance(6.6);
    }

    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 4;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [strings.doc.cashOpening, fmt.money(cf.opening)],
        [strings.doc.cashNow, fmt.money(cf.now)],
        [strings.doc.cashLowest, `${fmt.money(cf.lowest.balance)} (${cf.lowest.date || '-'})`],
        [strings.doc.cashEnd, fmt.money(cf.end)]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.3), 2.3, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    const colW = [28, 36, 36, 36, doc.contentW - 28 - 36 - 36 - 36];
    const xs: number[] = [];
    let cx = doc.pad;
    for (const cw of colW) { xs.push(cx); cx += cw; }
    if (doc.ensureSpace(5.4)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, accent));
      doc.push(textEl(xs[0] + 1, doc.y + 3.7, strings.doc.cashColMonth, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[1] + colW[1] - 1, doc.y + 3.7, strings.doc.cashColIn, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.7, strings.doc.cashColOut, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.7, strings.doc.cashColBalance, 2.0, PALETTE.headerInk, { bold: true }));
      doc.push(textEl(xs[4] + 2, doc.y + 3.7, strings.doc.cashColKind, 2.0, PALETTE.headerInk, { bold: true }));
      doc.advance(5.4);
    }
    for (const m of cf.months) {
      if (!doc.canContinue || !doc.ensureSpace(4.8)) break;
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, m.balance < 0 ? '#fef2f2' : PALETTE.bg, PALETTE.gridLight, 0.14));
      doc.push(textEl(xs[0] + 1, doc.y + 3.3, m.month, 1.9, PALETTE.ink, { bold: true }));
      doc.push(rightTextEl(xs[1] + colW[1] - 1, doc.y + 3.3, fmt.money(m.in), 1.9, PALETTE.ink));
      doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.3, fmt.money(m.out), 1.9, PALETTE.ink));
      doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.3, fmt.money(m.balance), 1.9, m.balance < 0 ? PALETTE.warnInk : PALETTE.ink, { bold: true }));
      doc.push(textEl(xs[4] + 2, doc.y + 3.3, strings.doc[CASH_LABEL[cashMonthKind(m, today)]], 1.9, PALETTE.inkMuted));
      doc.advance(4.8);
    }
    if (doc.canContinue && cf.undated.length > 0 && doc.ensureSpace(6.0)) {
      doc.advance(1.5);
      const uSum = roundTo(cf.undated.reduce((s, mv) => s + mv.amount, 0), budget.decimals.amount);
      const msg = strings.doc.cashUndatedNotice.replace('{count}', String(cf.undated.length)).replace('{amount}', fmt.money(uSum));
      emitPaginatedLines(doc, wrapText(msg, doc.contentW - 2, 1.95), doc.pad + 1, 1.95, 3.0, PALETTE.warnInk, { italic: true });
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: cf.months.length, totals };
  }

  // --- 0A-nonies. ACCOUNTING BOOKS & ENTRIES REPORT (B7) -------------------
  if (options.kind === 'accounting') {
    const books = booksOf(budget, '', '');
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();
    if (doc.ensureSpace(6.2)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.5, '#fff7ed', PALETTE.warnInk, 0.2));
      doc.push(textEl(doc.pad + 1.5, doc.y + 3.7, truncateText(strings.doc.accountingDisclaimer, doc.contentW - 3, 1.9), 1.9, PALETTE.warnInk, { bold: true }));
      doc.advance(6.6);
    }

    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 4;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [strings.doc.accReceived, String(books.received.length)],
        [strings.doc.accIssued, String(books.issued.length)],
        [strings.doc.accEntries, `${books.entries.length} (${fmt.money(books.debit)})`],
        [strings.doc.purchasesColProblems, String(books.problems.length)]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.3), 2.3, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    const emitBook = (heading: string, rows: typeof books.received) => {
      if (!doc.canContinue || rows.length === 0 || !doc.ensureSpace(12)) return;
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.8, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.0, heading, 2.3, PALETTE.headerInk, { bold: true }));
      doc.advance(6.6);
      const colW = [20, 22, doc.contentW - 20 - 22 - 22 - 24 - 20 - 24, 22, 24, 20, 24];
      const xs: number[] = [];
      let cx = doc.pad;
      for (const cw of colW) { xs.push(cx); cx += cw; }
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.4, strings.doc.ordersColDate, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.4, strings.doc.ordersColNumber, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[2] + 1, doc.y + 3.4, strings.doc.purchasesColSupplier, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[3] + 1, doc.y + 3.4, strings.doc.accColAccount, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.4, strings.doc.purchasesColBase, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.4, strings.doc.purchasesColVat, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.4, strings.doc.purchasesColDue, 1.9, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const r of rows) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(xs[0] + 1, doc.y + 3.2, r.date, 1.85, PALETTE.ink));
        doc.push(textEl(xs[1] + 1, doc.y + 3.2, truncateText(r.number, colW[1] - 2, 1.85), 1.85, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[2] + 1, doc.y + 3.2, truncateText(r.name, colW[2] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(xs[3] + 1, doc.y + 3.2, r.account, 1.85, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.2, fmt.money(r.base), 1.85, PALETTE.ink));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.2, fmt.money(r.vat), 1.85, PALETTE.ink));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.2, fmt.money(r.due), 1.85, PALETTE.ink, { bold: true }));
        doc.advance(4.6);
      }
      doc.advance(2.5);
    };

    emitBook(strings.doc.accReceived, books.received);
    emitBook(strings.doc.accIssued, books.issued);

    if (doc.canContinue && books.entries.length > 0 && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.8, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.0, `${strings.doc.accEntries} (${strings.doc.accDebit}: ${fmt.money(books.debit)} / ${strings.doc.accCredit}: ${fmt.money(books.credit)})`, 2.2, PALETTE.headerInk, { bold: true }));
      doc.advance(6.6);
      for (const entry of books.entries) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        const summaryLine = `#${entry.number} · ${entry.date} · ${entry.document} · ${entry.name} — ${entry.lines.map((l) => `${l.account} (${l.debit ? `D ${fmt.money(l.debit)}` : `H ${fmt.money(l.credit)}`})`).join(' | ')}`;
        emitPaginatedLines(doc, wrapText(summaryLine, doc.contentW - 2, 1.85), doc.pad + 1, 1.85, 2.9, PALETTE.ink);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: books.entries.length, totals };
  }

  // --- 0A-quinquies. SAFETY & HEALTH STUDY (C5 — RD 1627/1997) -------------
  if (options.kind === 'safety') {
    const summary = options.safetySummary ?? evaluateSafetyStudy({ budget, amounts });
    const ss = safetyLocaleFor(options.locale);
    const accent = tpl?.accentColor || PALETTE.accent;
    const { meta, requirement } = summary;
    const modeTitle = meta.studyType === 'ess' ? ss.docTitleEss : ss.docTitleEbss;

    doc.startFirstPage();

    if (summary.hasEstimated && doc.ensureSpace(6.5)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.8, '#fff7ed', PALETTE.warnInk, 0.2));
      doc.push(textEl(doc.pad + 1.5, doc.y + 3.9, truncateText(ss.estimatedNote, doc.contentW - 3, 1.9), 1.9, PALETTE.warnInk, { bold: true }));
      doc.advance(7.0);
    }

    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 4;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [ss.labelStudyType, meta.studyType.toUpperCase() + (requirement.mismatch ? ` (! ${requirement.requiredType.toUpperCase()})` : '')],
        [ss.labelSafetyPem, fmt.money(summary.safetyPem)],
        [ss.labelSharePem, `${fmt.num(summary.shareOfPemPct, 2)}%`],
        [ss.labelManDays, `${requirement.estimatedManDays} (${catalogueOf(options.locale).costTools.safety.kpiWorkersSub.replace('{max}', String(meta.maxWorkers)).replace('{months}', String(meta.durationMonths))})`]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.3), 2.3, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    // Section 1: Regulatory check & Memory
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `${section(1, ss.secMemory)} — ${modeTitle}`, 2.4, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const metaLines = [
        `${ss.labelPromoter}: ${meta.promoter || '-'} · ${ss.labelAuthor}: ${meta.author || '-'} · ${ss.labelCoordinator}: ${meta.coordinator || '-'}`,
        `${ss.labelLocation}: ${meta.location || '-'} · ${ss.labelEmergency}: ${[meta.emergencyCenter, meta.emergencyPhone].filter(Boolean).join(' · ') || '112'}`,
        `${ss.labelRequired}: ${requirement.requiredType === 'ess' ? ss.docTitleEss : ss.docTitleEbss}${requirement.triggers.length ? ` (${requirement.triggers.map((tr) => ss.triggers[tr]).join('; ')})` : ''}`
      ];
      for (const line of metaLines) {
        if (!doc.canContinue) break;
        emitPaginatedLines(doc, wrapText(line, doc.contentW - 2, 2.0), doc.pad + 1, 2.0, 3.1, PALETTE.ink);
      }
      doc.advance(2.0);
    }

    // Section 2: Safety Budget table
    if (doc.canContinue && doc.ensureSpace(14)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, section(2, ss.secBudget), 2.4, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const colW = [18, 30, doc.contentW - 18 - 30 - 10 - 16 - 20 - 22, 10, 16, 20, 22];
      const xs: number[] = [];
      let cx = doc.pad;
      for (const cw of colW) { xs.push(cx); cx += cw; }
      if (doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, ss.colCode, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.7, ss.colCategory, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[2] + 1, doc.y + 3.7, ss.colTitle, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[3] + 1, doc.y + 3.7, ss.colUnit, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, ss.colQty, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, ss.colPrice, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, ss.colAmount, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(5.4);
      }
      for (const row of summary.measures) {
        const title = wrapText(row.measure.title, colW[2] - 2, 1.9);
        const rowH = 4.8 + Math.max(0, title.length - 1) * 2.6;
        if (!doc.canContinue || !doc.ensureSpace(rowH)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(codeText(xs[0] + 1, doc.y + 3.3, row.measure.code, colW[0] - 2, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.3, truncateText(ss.categories[row.measure.category], colW[1] - 2, 1.85), 1.85, PALETTE.inkMuted));
        title.forEach((line, at) => doc.push(textEl(xs[2] + 1, doc.y + 3.3 + at * 2.6, line, 1.9, PALETTE.ink)));
        doc.push(textEl(xs[3] + 1, doc.y + 3.3, truncateText(row.measure.unit, colW[3] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.3, fmt.num(row.measure.quantity, budget.decimals.quantity), 1.9, PALETTE.ink));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.3, fmt.price(row.measure.unitPrice), 1.9, PALETTE.ink));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.3, fmt.money(row.amount), 1.9, PALETTE.ink, { bold: true }));
        doc.advance(rowH);
      }
      if (doc.canContinue && doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.totalBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, ss.totalLabel, 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, fmt.money(summary.safetyPem), 2.1, PALETTE.ink, { bold: true }));
        doc.advance(7.4);
      }
    }

    // Section 3: Risk Matrix
    if (doc.canContinue && summary.riskMatrix.length > 0 && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, section(3, ss.secRisks), 2.4, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      for (const r of summary.riskMatrix) {
        if (!doc.canContinue) break;
        const line = `• ${ss.risks[r.risk]} — ${ss.colMeasures}: ${r.measureCodes.join(', ')}${r.standards.length ? ` (${r.standards.join(' · ')})` : ''}`;
        emitPaginatedLines(doc, wrapText(line, doc.contentW - 2, 1.95), doc.pad + 1, 1.95, 3.0, PALETTE.ink);
      }
      doc.advance(2.0);
    }

    // Section 4: Preventive General Conditions
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, section(summary.riskMatrix.length > 0 ? 4 : 3, ss.secSpecs), 2.4, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const specs = meta.generalConditions.trim() || ss.defaultGeneralConditions;
      emitPaginatedLines(doc, wrapText(specs, doc.contentW - 2, 1.95), doc.pad + 1, 1.95, 3.0, PALETTE.ink);
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: summary.measures.length, totals };
  }

  // --- 0A-quater. QUALITY CONTROL PLAN & RESULTS (C4) ----------------------
  if (options.kind === 'quality') {
    const summary = options.qualitySummary ?? evaluateQualityPlan({ budget, amounts });
    const normLoc = (options.locale || 'es').trim().toLowerCase();
    const qs = normLoc.startsWith('gl')
      ? gl.costTools.quality
      : normLoc.startsWith('en')
        ? en.costTools.quality
        : es.costTools.quality;
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();

    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 5;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [qs.kpiChecks, `${summary.totals.totalChecks} (${summary.totals.totalPlanned})`],
        [qs.kpiExecuted, `${summary.totals.totalExecuted} / ${summary.totals.totalPlanned}`],
        [qs.kpiCompliance, `${fmt.num(summary.totals.compliancePct, 1)}%`],
        [qs.kpiFailed, `${summary.totals.failedCount} (BCF: ${summary.totals.openBcfCount})`],
        [qs.kpiBudget, `${fmt.money(summary.totals.estimatedCost)} (${fmt.num(summary.totals.pemSharePercent, 2)}%)`]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.4), 2.4, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `1. ${qs.tabPlan}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }

    if (summary.checks.length === 0) {
      emitPaginatedLines(doc, wrapText(qs.emptyPlan, doc.contentW - 2, 2.1), doc.pad + 1, 2.1, 3.2, PALETTE.inkMuted, { italic: true });
    } else {
      const colW = [16, doc.contentW - 16 - 20 - 32 - 14 - 14 - 22 - 22, 20, 32, 14, 14, 22, 22];
      const xs: number[] = [];
      let cx = doc.pad;
      for (const cw of colW) { xs.push(cx); cx += cw; }
      if (doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, qs.colCode, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.7, qs.colTitle, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[2] + 1, doc.y + 3.7, qs.colItem, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[3] + 1, doc.y + 3.7, qs.colStandard, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, qs.colPlanned, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, qs.colExecuted, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[6] + 1, doc.y + 3.7, qs.colStatus, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[7] + colW[7] - 1, doc.y + 3.7, qs.colCost, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(5.4);
      }
      for (const row of summary.checks) {
        if (!doc.canContinue || !doc.ensureSpace(4.8)) break;
        const bg = row.status === 'nonConforming' ? '#fff7ed' : PALETTE.bg;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, bg, PALETTE.gridLight, 0.14));
        doc.push(codeText(xs[0] + 1, doc.y + 3.3, row.check.code, colW[0] - 2, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.3, truncateText(row.check.title, colW[1] - 2, 1.9), 1.9, PALETTE.ink));
        doc.push(textEl(xs[2] + 1, doc.y + 3.3, truncateText(row.check.itemCode || '-', colW[2] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(xs[3] + 1, doc.y + 3.3, truncateText(row.check.standard || '-', colW[3] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.3, String(row.check.plannedCount), 1.9, PALETTE.ink));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.3, String(row.executedCount), 1.9, PALETTE.ink));
        doc.push(textEl(xs[6] + 1, doc.y + 3.3, truncateText(qs.statuses[row.status], colW[6] - 2, 1.9), 1.9, row.status === 'nonConforming' ? PALETTE.warnInk : PALETTE.ink));
        doc.push(rightTextEl(xs[7] + colW[7] - 1, doc.y + 3.3, fmt.money(row.estimatedCost), 1.9, PALETTE.ink));
        doc.advance(4.8);
      }
      if (doc.canContinue && doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.totalBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, qs.totalLabel, 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, String(summary.totals.totalPlanned), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, String(summary.totals.totalExecuted), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[7] + colW[7] - 1, doc.y + 3.7, fmt.money(summary.totals.estimatedCost), 2.1, PALETTE.ink, { bold: true }));
        doc.advance(7.4);
      }
    }

    const allRes = summary.checks.flatMap((c) => c.results.map((r) => ({ check: c.check, r })));
    if (doc.canContinue && allRes.length > 0 && doc.ensureSpace(14)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `2. ${qs.tabResults}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const rW = [16, 22, 18, doc.contentW - 16 - 22 - 18 - 26 - 26 - 22 - 22, 26, 26, 22, 22];
      const rX: number[] = [];
      let rx = doc.pad;
      for (const cw of rW) { rX.push(rx); rx += cw; }
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(rX[0] + 1, doc.y + 3.4, qs.colCode, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[1] + 1, doc.y + 3.4, qs.colLot, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[2] + 1, doc.y + 3.4, qs.colDate, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[3] + 1, doc.y + 3.4, qs.colLab, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[4] + 1, doc.y + 3.4, qs.colMeasured, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[5] + 1, doc.y + 3.4, qs.colRequired, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[6] + 1, doc.y + 3.4, qs.colStatus, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[7] + 1, doc.y + 3.4, qs.colBcf, 1.95, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const { check, r } of allRes) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        const bg = r.result.status === 'fail' ? '#fff7ed' : PALETTE.bg;
        const bcfLabel = r.result.bcfTopicGuid ? (r.bcfStatus ?? r.result.bcfTopicGuid.slice(0, 8)) : '-';
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, bg, PALETTE.gridLight, 0.14));
        doc.push(codeText(rX[0] + 1, doc.y + 3.1, check.code, rW[0] - 2, 1.85, PALETTE.ink));
        doc.push(textEl(rX[1] + 1, doc.y + 3.1, truncateText(r.result.lot || '-', rW[1] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(rX[2] + 1, doc.y + 3.1, truncateText(r.result.date || '-', rW[2] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(rX[3] + 1, doc.y + 3.1, truncateText(r.result.lab || '-', rW[3] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(rX[4] + 1, doc.y + 3.1, truncateText(r.result.measuredValue || '-', rW[4] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(rX[5] + 1, doc.y + 3.1, truncateText(r.result.requiredValue || '-', rW[5] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(rX[6] + 1, doc.y + 3.1, truncateText(qs.resultStatuses[r.result.status], rW[6] - 2, 1.85), 1.85, r.result.status === 'fail' ? PALETTE.warnInk : PALETTE.ink));
        doc.push(textEl(rX[7] + 1, doc.y + 3.1, truncateText(bcfLabel, rW[7] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.advance(4.6);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: summary.checks.length, totals };
  }

  // --- 0A-quinquies. PURCHASES & CONTRACTS REPORT (B2 + B3) ----------------
  if (options.kind === 'purchases') {
    const today = (options.header?.date ?? '').trim() || new Date().toISOString().slice(0, 10);
    const readLite = { budget, amounts };
    const requests = papersOf(budget, 'requests');
    const contracts = papersOf(budget, 'contracts');
    const cTotals = contractsTotals(budget);
    const accent = tpl?.accentColor || PALETTE.accent;
    const dStr = strings.doc;

    doc.startFirstPage();

    if (doc.ensureSpace(8)) {
      const noteLines = wrapText(dStr.purchasesInternalNote, doc.contentW - 4, 2.0);
      const boxH = noteLines.length * 3.0 + 3.0;
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, boxH, '#fff7ed', PALETTE.warnInk, 0.25));
      emitPaginatedLines(doc, noteLines, doc.pad + 2, 2.0, 3.0, PALETTE.warnInk, { bold: true });
      doc.advance(3.2);
    }

    // Section 1: Price Requests & Quote Comparisons (B2)
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `1. ${dStr.purchasesRequestsTitle}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }

    if (requests.length === 0) {
      emitPaginatedLines(doc, [dStr.purchasesEmpty], doc.pad + 1, 2.1, 3.2, PALETTE.inkMuted, { italic: true });
      doc.advance(2.5);
    } else {
      for (const [, req] of requests) {
        if (!doc.canContinue || !doc.ensureSpace(12)) break;
        const cmp = compareQuotes(readLite, req, today);
        const costsHint = costsOfRequest(readLite, req);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.chapterBg, PALETTE.border, 0.2));
        doc.push(textEl(doc.pad + 1.2, doc.y + 3.7, truncateText(`${req.number ? `#${req.number} ` : ''}${req.title || '-'} (${req.date || '-'})`, doc.contentW - 60, 2.15), 2.15, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(doc.pad + doc.contentW - 1.2, doc.y + 3.7, `${dStr.purchasesBest}: ${fmt.money(cmp.best.total)} | ${dStr.purchasesChosen}: ${fmt.money(cmp.chosen.total)}`, 2.0, PALETTE.ink));
        doc.advance(5.4);

        const qW = [doc.contentW - 16 - 26 - 26 - 28, 16, 26, 26, 28];
        const qX: number[] = [];
        let qx = doc.pad;
        for (const cw of qW) { qX.push(qx); qx += cw; }
        if (doc.ensureSpace(4.8)) {
          doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, PALETTE.subChapterBg, PALETTE.grid, 0.16));
          doc.push(textEl(qX[0] + 1, doc.y + 3.3, dStr.purchasesColSupplier, 1.95, PALETTE.ink, { bold: true }));
          doc.push(rightTextEl(qX[1] + qW[1] - 1, doc.y + 3.3, dStr.purchasesRank, 1.95, PALETTE.ink, { bold: true }));
          doc.push(rightTextEl(qX[2] + qW[2] - 1, doc.y + 3.3, dStr.purchasesColBase, 1.95, PALETTE.ink, { bold: true }));
          doc.push(rightTextEl(qX[3] + qW[3] - 1, doc.y + 3.3, dStr.purchasesDiff, 1.95, PALETTE.ink, { bold: true }));
          doc.push(textEl(qX[4] + 1, doc.y + 3.3, dStr.purchasesColProblems, 1.95, PALETTE.ink, { bold: true }));
          doc.advance(4.8);
        }
        req.quotes.forEach((qt, idx) => {
          if (!doc.canContinue || !doc.ensureSpace(4.6)) return;
          const qSum = cmp.quotes[idx];
          const flags = [
            ...(qSum.missing > 0 ? [`-${qSum.missing}`] : []),
            ...(qSum.zeros > 0 ? [`0x${qSum.zeros}`] : []),
            ...(qSum.expired ? ['exp'] : [])
          ].join(', ');
          doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, PALETTE.bg, PALETTE.gridLight, 0.14));
          doc.push(textEl(qX[0] + 1, doc.y + 3.1, truncateText(supplierName(budget, qt.supplier) || qt.supplier, qW[0] - 2, 1.9), 1.9, PALETTE.ink));
          doc.push(rightTextEl(qX[1] + qW[1] - 1, doc.y + 3.1, qSum.rank === null ? '-' : String(qSum.rank), 1.9, PALETTE.ink, { bold: qSum.rank === 1 }));
          doc.push(rightTextEl(qX[2] + qW[2] - 1, doc.y + 3.1, fmt.money(qSum.total), 1.9, PALETTE.ink));
          doc.push(rightTextEl(qX[3] + qW[3] - 1, doc.y + 3.1, qSum.difference === null ? '-' : fmt.money(qSum.difference), 1.9, PALETTE.inkMuted));
          doc.push(textEl(qX[4] + 1, doc.y + 3.1, truncateText(flags || '-', qW[4] - 2, 1.85), 1.85, flags ? PALETTE.warnInk : PALETTE.inkMuted));
          doc.advance(4.6);
        });
        if (costsHint && doc.canContinue && doc.ensureSpace(4.0)) {
          doc.push(textEl(doc.pad + 1.2, doc.y + 2.8, `${dStr.purchasesChosen}: ${costsHint.count} (${costsHint.left} / ${costsHint.twice})`, 1.85, PALETTE.inkMuted, { italic: true }));
          doc.advance(4.0);
        }
        doc.advance(2.0);
      }
    }

    // Section 2: Contracts & Purchase Orders (B3)
    if (doc.canContinue && doc.ensureSpace(14)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `2. ${dStr.purchasesContractsTitle}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }

    if (contracts.length === 0) {
      emitPaginatedLines(doc, [dStr.purchasesEmpty], doc.pad + 1, 2.1, 3.2, PALETTE.inkMuted, { italic: true });
    } else {
      const cW = [16, doc.contentW - 16 - 30 - 18 - 24 - 22 - 24 - 16, 30, 18, 24, 22, 24, 16];
      const cX: number[] = [];
      let cx = doc.pad;
      for (const cw of cW) { cX.push(cx); cx += cw; }
      if (doc.ensureSpace(5.2)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.2, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(cX[0] + 1, doc.y + 3.6, dStr.ordersColNumber, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(cX[1] + 1, doc.y + 3.6, dStr.ordersColTitle, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(cX[2] + 1, doc.y + 3.6, dStr.purchasesColSupplier, 1.95, PALETTE.ink, { bold: true }));
        doc.push(textEl(cX[3] + 1, doc.y + 3.6, dStr.purchasesColStatus, 1.95, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cX[4] + cW[4] - 1, doc.y + 3.6, dStr.purchasesColBase, 1.95, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cX[5] + cW[5] - 1, doc.y + 3.6, dStr.purchasesDiff, 1.95, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cX[6] + cW[6] - 1, doc.y + 3.6, dStr.purchasesColDue, 1.95, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cX[7] + cW[7] - 1, doc.y + 3.6, dStr.purchasesColProblems, 1.95, PALETTE.ink, { bold: true }));
        doc.advance(5.2);
      }
      for (const [, ct] of contracts) {
        if (!doc.canContinue || !doc.ensureSpace(4.8)) break;
        const sums = paperTotals(budget, ct);
        const exp = expectedTotal(readLite, ct);
        const probs = contractProblems(readLite, ct);
        const diff = roundTo(exp.agreed - exp.expected, budget.decimals.amount);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, probs.size > 0 ? '#fff7ed' : PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(cX[0] + 1, doc.y + 3.3, truncateText(ct.number || '-', cW[0] - 2, 1.9), 1.9, PALETTE.ink));
        doc.push(textEl(cX[1] + 1, doc.y + 3.3, truncateText(ct.title || '-', cW[1] - 2, 1.9), 1.9, PALETTE.ink));
        doc.push(textEl(cX[2] + 1, doc.y + 3.3, truncateText(supplierName(budget, ct.supplier) || '-', cW[2] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(cX[3] + 1, doc.y + 3.3, truncateText(catalogueOf(options.locale).cost.contracts.status[ct.status], cW[3] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(rightTextEl(cX[4] + cW[4] - 1, doc.y + 3.3, fmt.money(sums.base), 1.9, PALETTE.ink));
        doc.push(rightTextEl(cX[5] + cW[5] - 1, doc.y + 3.3, fmt.money(diff), 1.9, PALETTE.inkMuted));
        doc.push(rightTextEl(cX[6] + cW[6] - 1, doc.y + 3.3, fmt.money(sums.due), 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cX[7] + cW[7] - 1, doc.y + 3.3, String(probs.size), 1.9, probs.size > 0 ? PALETTE.warnInk : PALETTE.inkMuted));
        doc.advance(4.8);
      }
      if (doc.canContinue && doc.ensureSpace(12)) {
        doc.advance(2.0);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.2, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(doc.pad + 1.2, doc.y + 3.6, dStr.purchasesAgreed, 2.05, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(doc.pad + doc.contentW - 1.2, doc.y + 3.6, fmt.money(cTotals.agreed), 2.05, PALETTE.ink, { bold: true }));
        doc.advance(5.2);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.2, PALETTE.totalBg, PALETTE.border, 0.18));
        doc.push(textEl(doc.pad + 1.2, doc.y + 3.6, dStr.purchasesPending, 2.05, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(doc.pad + doc.contentW - 1.2, doc.y + 3.6, fmt.money(cTotals.pending), 2.05, PALETTE.ink, { bold: true }));
        doc.advance(5.2);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: requests.length + contracts.length, totals };
  }

  // --- 0A-sexies. DELIVERIES & INVOICES REPORT (B4) ------------------------
  if (options.kind === 'invoices') {
    const today = (options.header?.date ?? '').trim() || new Date().toISOString().slice(0, 10);
    const contracts = papersOf(budget, 'contracts');
    const deliveries = papersOf(budget, 'deliveries');
    const invoices = papersOf(budget, 'invoices');
    const certList = options.certifications ?? (options.certification ? [options.certification] : []);
    const periods = certifiedPeriods(budget, amounts, certList);
    const recSums = invoiceSums(budget, 'received', today);
    const issSums = invoiceSums(budget, 'issued', today);
    const accent = tpl?.accentColor || PALETTE.accent;
    const dStr = strings.doc;

    doc.startFirstPage();

    // Summary KPIs for received & issued invoices
    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 5;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [`${dStr.purchasesReceived} (${dStr.purchasesColBase})`, fmt.money(recSums.base)],
        [`${dStr.purchasesReceived} (${dStr.purchasesPaid})`, fmt.money(recSums.paid)],
        [`${dStr.purchasesReceived} (${dStr.purchasesOverdue})`, fmt.money(recSums.overdue)],
        [`${dStr.purchasesIssued} (${dStr.purchasesColBase})`, fmt.money(issSums.base)],
        [dStr.purchasesKept, fmt.money(roundTo(recSums.kept + issSums.kept, budget.decimals.amount))]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.3), 2.3, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    // Section 1: Deliveries & Contract progress
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `1. ${dStr.purchasesDeliveriesTitle}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }

    if (contracts.length > 0 && doc.canContinue) {
      const pW = [16, doc.contentW - 16 - 26 - 26 - 26 - 26, 26, 26, 26, 26];
      const pX: number[] = [];
      let px = doc.pad;
      for (const cw of pW) { pX.push(px); px += cw; }
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(pX[0] + 1, doc.y + 3.4, dStr.ordersColNumber, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(pX[1] + 1, doc.y + 3.4, dStr.ordersColTitle, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(pX[2] + pW[2] - 1, doc.y + 3.4, dStr.purchasesAgreed, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(pX[3] + pW[3] - 1, doc.y + 3.4, dStr.purchasesInvoiced, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(pX[4] + pW[4] - 1, doc.y + 3.4, dStr.purchasesPaid, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(pX[5] + pW[5] - 1, doc.y + 3.4, dStr.purchasesUnpaid, 1.9, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const [key, ct] of contracts) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        const prog = contractProgress(budget, key, ct);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(pX[0] + 1, doc.y + 3.1, truncateText(ct.number || '-', pW[0] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(pX[1] + 1, doc.y + 3.1, truncateText(ct.title || '-', pW[1] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(rightTextEl(pX[2] + pW[2] - 1, doc.y + 3.1, fmt.money(prog.base.ordered), 1.85, PALETTE.ink));
        doc.push(rightTextEl(pX[3] + pW[3] - 1, doc.y + 3.1, fmt.money(prog.base.invoiced), 1.85, PALETTE.ink));
        doc.push(rightTextEl(pX[4] + pW[4] - 1, doc.y + 3.1, fmt.money(prog.base.paid), 1.85, PALETTE.ink));
        doc.push(rightTextEl(pX[5] + pW[5] - 1, doc.y + 3.1, fmt.money(prog.base.left), 1.85, PALETTE.inkMuted));
        doc.advance(4.6);
      }
      doc.advance(2.5);
    }

    if (deliveries.length > 0 && doc.canContinue) {
      const dW = [20, 20, doc.contentW - 20 - 20 - 22 - 18, 22, 18];
      const dX: number[] = [];
      let dx = doc.pad;
      for (const cw of dW) { dX.push(dx); dx += cw; }
      if (doc.ensureSpace(4.8)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(dX[0] + 1, doc.y + 3.3, dStr.ordersColNumber, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(dX[1] + 1, doc.y + 3.3, dStr.ordersColDate, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(dX[2] + 1, doc.y + 3.3, dStr.purchasesColSupplier, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(dX[3] + dW[3] - 1, doc.y + 3.3, dStr.ordersColLines, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(dX[4] + dW[4] - 1, doc.y + 3.3, dStr.purchasesColProblems, 1.9, PALETTE.ink, { bold: true }));
        doc.advance(4.8);
      }
      for (const [key, del] of deliveries) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        const probs = deliveryProblems(budget, key, del);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, probs.count > 0 ? '#fff7ed' : PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(dX[0] + 1, doc.y + 3.1, truncateText(del.number || '-', dW[0] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(dX[1] + 1, doc.y + 3.1, truncateText(del.date || '-', dW[1] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(dX[2] + 1, doc.y + 3.1, truncateText(supplierName(budget, del.supplier) || '-', dW[2] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(rightTextEl(dX[3] + dW[3] - 1, doc.y + 3.1, String(del.lines.length), 1.85, PALETTE.ink));
        doc.push(rightTextEl(dX[4] + dW[4] - 1, doc.y + 3.1, String(probs.count), 1.85, probs.count > 0 ? PALETTE.warnInk : PALETTE.inkMuted));
        doc.advance(4.6);
      }
      doc.advance(3.0);
    }

    // Section 2: Invoices
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `2. ${dStr.purchasesInvoicesTitle}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }
    if (invoices.length === 0) {
      emitPaginatedLines(doc, [dStr.purchasesEmpty], doc.pad + 1, 2.1, 3.2, PALETTE.inkMuted, { italic: true });
    } else {
      const iW = [18, 18, doc.contentW - 18 - 18 - 18 - 22 - 20 - 22 - 14, 18, 22, 20, 22, 14];
      const iX: number[] = [];
      let ix = doc.pad;
      for (const cw of iW) { iX.push(ix); ix += cw; }
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(iX[0] + 1, doc.y + 3.4, dStr.ordersColNumber, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(iX[1] + 1, doc.y + 3.4, dStr.ordersColDate, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(iX[2] + 1, doc.y + 3.4, dStr.purchasesColSupplier, 1.9, PALETTE.ink, { bold: true }));
        doc.push(textEl(iX[3] + 1, doc.y + 3.4, dStr.purchasesColStatus, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(iX[4] + iW[4] - 1, doc.y + 3.4, dStr.purchasesColBase, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(iX[5] + iW[5] - 1, doc.y + 3.4, dStr.purchasesColVat, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(iX[6] + iW[6] - 1, doc.y + 3.4, dStr.purchasesColDue, 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(iX[7] + iW[7] - 1, doc.y + 3.4, dStr.purchasesColProblems, 1.9, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const [key, inv] of invoices) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        const sums = paperTotals(budget, inv);
        const probs = invoiceProblems(budget, key, inv, periods);
        const party = inv.kind === 'issued' ? inv.customer || dStr.purchasesIssued : supplierName(budget, inv.supplier) || '-';
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, probs.count > 0 ? '#fff7ed' : PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(iX[0] + 1, doc.y + 3.1, truncateText(inv.number || '-', iW[0] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(iX[1] + 1, doc.y + 3.1, truncateText(inv.date || '-', iW[1] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(textEl(iX[2] + 1, doc.y + 3.1, truncateText(party, iW[2] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(iX[3] + 1, doc.y + 3.1, truncateText(catalogueOf(options.locale).cost.invoices.status[inv.status], iW[3] - 2, 1.85), 1.85, PALETTE.inkMuted));
        doc.push(rightTextEl(iX[4] + iW[4] - 1, doc.y + 3.1, fmt.money(sums.base), 1.85, PALETTE.ink));
        doc.push(rightTextEl(iX[5] + iW[5] - 1, doc.y + 3.1, fmt.money(sums.vat), 1.85, PALETTE.inkMuted));
        doc.push(rightTextEl(iX[6] + iW[6] - 1, doc.y + 3.1, fmt.money(sums.due), 1.85, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(iX[7] + iW[7] - 1, doc.y + 3.1, String(probs.count), 1.85, probs.count > 0 ? PALETTE.warnInk : PALETTE.inkMuted));
        doc.advance(4.6);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: deliveries.length + invoices.length, totals };
  }

  // --- 0A-ter. CARBON FOOTPRINT & ENVIRONMENTAL IMPACTS (EN 15804 — C3) ----
  if (options.kind === 'carbon') {
    const summary =
      options.carbonSummary ??
      computeCarbonSummary({ budget, amounts }, { chapterIds: options.chapterIds });
    const study = carbonStudyOf(budget);
    const normLoc = (options.locale || 'es').trim().toLowerCase();
    const cs = normLoc.startsWith('gl')
      ? gl.costTools.carbon
      : normLoc.startsWith('en')
        ? en.costTools.carbon
        : es.costTools.carbon;
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();

    if (summary.totals.hasIndicativeReference && doc.ensureSpace(9)) {
      const lines = wrapText(cs.referenceDisclaimer, doc.contentW - 4, 2.0);
      const boxH = lines.length * 3.0 + 3.0;
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, boxH, '#fff7ed', PALETTE.warnInk, 0.25));
      emitPaginatedLines(doc, lines, doc.pad + 2, 2.0, 3.0, PALETTE.warnInk, { bold: true });
      doc.advance(3.5);
    }

    // KPI strip
    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 5;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [cs.kpiGwp, `${fmt.num(summary.totals.gwpTonnesCo2e, 3)} t CO2e`],
        [
          cs.kpiIntensity,
          summary.totals.gwpPerM2 !== null ? `${fmt.num(summary.totals.gwpPerM2, 2)} kg/m2` : '-'
        ],
        [cs.kpiEnergy, `${fmt.num(summary.totals.energyGj, 3)} GJ`],
        [cs.kpiWater, `${fmt.num(summary.totals.waterM3, 3)} m3`],
        [cs.kpiCoverage, `${fmt.num(summary.totals.coverageByItemsPct, 1)}% (${fmt.num(summary.totals.coverageByPemPct, 1)}% PEM)`]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.4), 2.4, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    // Section 1: Chapters table
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `1. ${cs.sectionChapters}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }

    if (summary.byChapter.length === 0) {
      emitPaginatedLines(doc, wrapText(cs.emptySummary, doc.contentW - 2, 2.1), doc.pad + 1, 2.1, 3.2, PALETTE.inkMuted, { italic: true });
      doc.advance(2);
    } else {
      const colW = [18, doc.contentW - 18 - 24 - 24 - 16 - 22 - 20, 24, 24, 16, 22, 20];
      const xs: number[] = [];
      let cx = doc.pad;
      for (const cw of colW) { xs.push(cx); cx += cw; }
      const hRow = 5.4;
      if (doc.ensureSpace(hRow + 5)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, hRow, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, cs.colChapter, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.7, cs.colSummary, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.7, cs.colPem, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.7, cs.colGwp, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, cs.colShare, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, cs.colEnergy, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, cs.colWater, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(hRow);
      }

      for (const ch of summary.byChapter) {
        if (!doc.canContinue || !doc.ensureSpace(4.8)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(codeText(xs[0] + 1, doc.y + 3.3, ch.code, colW[0] - 2, 1.95, PALETTE.ink));
        doc.push(textEl(xs[1] + 1, doc.y + 3.3, truncateText(ch.title, colW[1] - 2, 1.95), 1.95, PALETTE.ink));
        doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.3, fmt.money(ch.pemAmount), 1.95, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.3, fmt.num(ch.gwpKgCo2e, 2), 1.95, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.3, `${fmt.num(ch.shareGwpPct, 1)}%`, 1.95, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.3, fmt.num(ch.energyMj, 1), 1.95, PALETTE.ink));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.3, fmt.num(ch.waterM3, 3), 1.95, PALETTE.ink));
        doc.advance(4.8);
      }

      if (doc.canContinue && doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.totalBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, cs.totalLabel, 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[2] + colW[2] - 1, doc.y + 3.7, fmt.money(summary.totals.totalPem), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[3] + colW[3] - 1, doc.y + 3.7, fmt.num(summary.totals.gwpKgCo2e, 2), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, `${fmt.num(100, 1)}%`, 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, fmt.num(summary.totals.energyMj, 1), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, fmt.num(summary.totals.waterM3, 3), 2.1, PALETTE.ink, { bold: true }));
        doc.advance(7.4);
      }
    }

    // Section 2: Top emitting materials / hotspots
    if (doc.canContinue && summary.byResource.length > 0 && doc.ensureSpace(14)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `2. ${cs.sectionResources}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const topRes = summary.byResource.slice(0, 15);
      const rW = [22, doc.contentW - 22 - 22 - 26 - 18 - 28, 22, 26, 18, 28];
      const rX: number[] = [];
      let rx = doc.pad;
      for (const cw of rW) { rX.push(rx); rx += cw; }
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(rX[0] + 1, doc.y + 3.4, cs.colCode, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[1] + 1, doc.y + 3.4, cs.colSummary, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(rX[2] + rW[2] - 1, doc.y + 3.4, cs.colQuantity, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(rX[3] + rW[3] - 1, doc.y + 3.4, cs.colGwp, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(rX[4] + rW[4] - 1, doc.y + 3.4, cs.colShare, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(rX[5] + 1, doc.y + 3.4, cs.colSource, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const r of topRes) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(codeText(rX[0] + 1, doc.y + 3.1, r.code, rW[0] - 2, 1.9, PALETTE.ink));
        doc.push(textEl(rX[1] + 1, doc.y + 3.1, truncateText(r.summary, rW[1] - 2, 1.9), 1.9, PALETTE.ink));
        doc.push(rightTextEl(rX[2] + rW[2] - 1, doc.y + 3.1, `${fmt.num(r.totalQuantity, 2)} ${r.unit}`, 1.9, PALETTE.inkMuted));
        doc.push(rightTextEl(rX[3] + rW[3] - 1, doc.y + 3.1, fmt.num(r.gwpKgCo2e, 2), 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(rX[4] + rW[4] - 1, doc.y + 3.1, `${fmt.num(r.shareGwpPct, 1)}%`, 1.9, PALETTE.inkMuted));
        doc.push(textEl(rX[5] + 1, doc.y + 3.1, truncateText(cs.sources[r.source], rW[5] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.advance(4.6);
      }
      doc.advance(3.0);
    }

    // Section 3: Top BIM elements (when linked via GUID)
    if (doc.canContinue && summary.byElement.length > 0 && doc.ensureSpace(14)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `3. ${cs.sectionElements}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const topEls = summary.byElement.slice(0, 15);
      const eW = [46, doc.contentW - 46 - 26 - 18 - 22, 26, 18, 22];
      const eX: number[] = [];
      let ex = doc.pad;
      for (const cw of eW) { eX.push(ex); ex += cw; }
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(eX[0] + 1, doc.y + 3.4, cs.colGuid, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(eX[1] + 1, doc.y + 3.4, cs.colItems, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(eX[2] + eW[2] - 1, doc.y + 3.4, cs.colGwp, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(eX[3] + eW[3] - 1, doc.y + 3.4, cs.colShare, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(eX[4] + eW[4] - 1, doc.y + 3.4, cs.colEnergy, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const el of topEls) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(eX[0] + 1, doc.y + 3.1, truncateText(el.guid, eW[0] - 2, 1.85), 1.85, PALETTE.ink));
        doc.push(textEl(eX[1] + 1, doc.y + 3.1, truncateText(el.itemCodes.join(', '), eW[1] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(rightTextEl(eX[2] + eW[2] - 1, doc.y + 3.1, fmt.num(el.gwpKgCo2e, 2), 1.9, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(eX[3] + eW[3] - 1, doc.y + 3.1, `${fmt.num(el.shareOfModelGwpPct, 1)}%`, 1.9, PALETTE.inkMuted));
        doc.push(rightTextEl(eX[4] + eW[4] - 1, doc.y + 3.1, fmt.num(el.energyMj, 1), 1.9, PALETTE.ink));
        doc.advance(4.6);
      }
      doc.advance(2.5);
    }

    if (doc.canContinue && study.methodologyNote.trim()) {
      emitPaginatedLines(doc, wrapText(study.methodologyNote.trim(), doc.contentW - 2, 2.0), doc.pad + 1, 2.0, 3.1, PALETTE.inkMuted, { italic: true });
    }

    const pages = doc.finish();
    return {
      pages,
      pageCount: pages.length,
      truncated: doc.truncated,
      itemCount: summary.byChapter.length,
      totals
    };
  }

  // --- 0A-bis. WASTE MANAGEMENT STUDY (RCD / RD 105/2008 — C2) ---------------
  if (options.kind === 'waste') {
    const summary =
      options.wasteSummary ??
      computeWasteSummary(
        { budget, amounts },
        { locale: options.locale, chapterIds: options.chapterIds }
      );
    const study = wasteStudyOf(budget);
    const normLoc = (options.locale || 'es').trim().toLowerCase();
    const ws = normLoc.startsWith('gl')
      ? gl.costTools.waste
      : normLoc.startsWith('en')
        ? en.costTools.waste
        : es.costTools.waste;
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();

    // Summary KPI strip
    const kpiH = 12;
    if (doc.ensureSpace(kpiH + 4)) {
      const colsK = 5;
      const gap = 2;
      const w = (doc.contentW - gap * (colsK - 1)) / colsK;
      const kpis: Array<[string, string]> = [
        [ws.kpiWeight, `${fmt.num(summary.totals.weightT, 3)} t`],
        [ws.kpiVolume, `${fmt.num(summary.totals.volumeM3, 3)} m3`],
        [ws.kpiHazardous, `${fmt.num(summary.totals.hazardousT, 3)} t`],
        [ws.kpiContainers, `${summary.totals.containers} (${fmt.num(study.containerM3, 1)} m3)`],
        [ws.kpiCost, `${fmt.money(summary.totals.managementCost)} (${fmt.num(summary.totals.pemSharePercent, 2)}%)`]
      ];
      kpis.forEach(([label, val], idx) => {
        const x = doc.pad + idx * (w + gap);
        doc.push(boxPoly(x, doc.y, w, kpiH, PALETTE.subChapterBg, PALETTE.grid, 0.2));
        doc.push(textEl(x + 1.5, doc.y + 4.2, truncateText(label, w - 3, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(x + 1.5, doc.y + 9.4, truncateText(val, w - 3, 2.5), 2.5, PALETTE.ink, { bold: true }));
      });
      doc.advance(kpiH + 3.5);
    }

    // Section 1: LER quantities table
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `1. ${ws.sectionLer}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
    }

    if (summary.byLer.length === 0) {
      emitPaginatedLines(doc, wrapText(ws.emptySummary, doc.contentW - 2, 2.2), doc.pad + 1, 2.2, 3.3, PALETTE.inkMuted, { italic: true });
      doc.advance(2);
    } else {
      const colW = [18, doc.contentW - 18 - 26 - 26 - 18 - 18 - 22, 26, 26, 18, 18, 22];
      const xs: number[] = [];
      let cx = doc.pad;
      for (const cw of colW) { xs.push(cx); cx += cw; }
      const hRow = 5.4;
      if (doc.ensureSpace(hRow + 5)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, hRow, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, ws.colLer, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.7, ws.colDescription, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[2] + 1, doc.y + 3.7, ws.colCategory, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(xs[3] + 1, doc.y + 3.7, ws.colTreatment, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, ws.colVolume, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, ws.colWeight, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, ws.colCost, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(hRow);
      }

      for (const r of summary.byLer) {
        if (!doc.canContinue || !doc.ensureSpace(4.8)) break;
        const bg = r.hazardous ? '#fff7ed' : PALETTE.bg;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.8, bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(xs[0] + 1, doc.y + 3.3, truncateText(r.ler, colW[0] - 2, 1.95), 1.95, r.hazardous ? PALETTE.warnInk : PALETTE.ink, { bold: r.hazardous }));
        doc.push(textEl(xs[1] + 1, doc.y + 3.3, truncateText(r.name, colW[1] - 2, 1.95), 1.95, PALETTE.ink));
        doc.push(textEl(xs[2] + 1, doc.y + 3.3, truncateText(ws.categories[r.category], colW[2] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(textEl(xs[3] + 1, doc.y + 3.3, truncateText(ws.treatments[r.treatment], colW[3] - 2, 1.9), 1.9, PALETTE.inkMuted));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.3, fmt.num(r.volumeM3, 3), 1.95, PALETTE.ink));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.3, fmt.num(r.weightT, 3), 1.95, PALETTE.ink));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.3, fmt.money(r.cost), 1.95, PALETTE.ink));
        doc.advance(4.8);
      }

      if (doc.canContinue && doc.ensureSpace(5.4)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.totalBg, PALETTE.border, 0.2));
        doc.push(textEl(xs[0] + 1, doc.y + 3.7, ws.totalLabel, 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[4] + colW[4] - 1, doc.y + 3.7, fmt.num(summary.totals.volumeM3, 3), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[5] + colW[5] - 1, doc.y + 3.7, fmt.num(summary.totals.weightT, 3), 2.1, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(xs[6] + colW[6] - 1, doc.y + 3.7, fmt.money(summary.totals.managementCost), 2.1, PALETTE.ink, { bold: true }));
        doc.advance(7.4);
      }
    }

    // Section 2: RD 105/2008 Art. 5.5 on-site separation thresholds
    if (doc.canContinue && doc.ensureSpace(12)) {
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.0, accent));
      doc.push(textEl(doc.pad + 1.5, doc.y + 4.1, `2. ${ws.sectionSeparation}`, 2.5, PALETTE.headerInk, { bold: true }));
      doc.advance(7.2);
      const sCols = [doc.contentW - 28 - 28 - 44, 28, 28, 44];
      const sX = [doc.pad, doc.pad + sCols[0], doc.pad + sCols[0] + 28, doc.pad + sCols[0] + 56];
      if (doc.ensureSpace(5.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.0, PALETTE.subChapterBg, PALETTE.border, 0.18));
        doc.push(textEl(sX[0] + 1, doc.y + 3.4, ws.colFraction, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(sX[1] + sCols[1] - 1, doc.y + 3.4, ws.colThreshold, 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(sX[2] + sCols[2] - 1, doc.y + 3.4, ws.colEstimated, 2.0, PALETTE.ink, { bold: true }));
        doc.push(textEl(sX[3] + 1, doc.y + 3.4, ws.colObligation, 2.0, PALETTE.ink, { bold: true }));
        doc.advance(5.0);
      }
      for (const c of summary.separationChecks) {
        if (!doc.canContinue || !doc.ensureSpace(4.6)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 4.6, c.mandatory ? '#fff7ed' : PALETTE.bg, PALETTE.gridLight, 0.14));
        doc.push(textEl(sX[0] + 1, doc.y + 3.1, ws.fractions[c.fraction], 1.95, PALETTE.ink, { bold: c.mandatory }));
        doc.push(rightTextEl(sX[1] + sCols[1] - 1, doc.y + 3.1, `${fmt.num(c.thresholdT, 1)} t`, 1.95, PALETTE.inkMuted));
        doc.push(rightTextEl(sX[2] + sCols[2] - 1, doc.y + 3.1, `${fmt.num(c.actualT, 3)} t`, 1.95, PALETTE.ink, { bold: c.mandatory }));
        doc.push(textEl(sX[3] + 1, doc.y + 3.1, c.mandatory ? ws.separationMandatory : ws.separationOptional, 1.95, c.mandatory ? PALETTE.warnInk : PALETTE.inkMuted, { bold: c.mandatory }));
        doc.advance(4.6);
      }
      doc.advance(1.5);
      if (doc.canContinue) emitPaginatedLines(doc, wrapText(ws.separationLaw, doc.contentW - 2, 2.1), doc.pad + 1, 2.1, 3.2, PALETTE.ink);
      doc.advance(3.0);
    }

    // Sections 3-5: Study narrative clauses
    const blocks: Array<[string, string]> = [
      [`3. ${ws.sectionPrevention}`, study.preventionNotes.trim() || ws.defaultPrevention],
      [`4. ${ws.sectionSeparationOps}`, study.separationNotes.trim() || ws.defaultSeparation],
      [`5. ${ws.sectionDestination}`, study.destinationNotes.trim() || ws.defaultDestination]
    ];
    for (const [heading, body] of blocks) {
      if (!doc.canContinue) break;
      if (doc.ensureSpace(10)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.6, PALETTE.subChapterBg, PALETTE.border, 0.2));
        doc.push(textEl(doc.pad + 1.5, doc.y + 3.9, heading, 2.3, PALETTE.ink, { bold: true }));
        doc.advance(6.6);
      }
      for (const para of body.split(/\n{2,}/)) {
        if (!doc.canContinue) break;
        emitPaginatedLines(doc, wrapText(para.replace(/\n/g, ' '), doc.contentW - 2, 2.1), doc.pad + 1, 2.1, 3.2, PALETTE.ink);
        doc.advance(1.2);
      }
      doc.advance(1.5);
    }

    const pages = doc.finish();
    return {
      pages,
      pageCount: pages.length,
      truncated: doc.truncated,
      itemCount: summary.byLer.length,
      totals
    };
  }

  // --- 0A. TECHNICAL SPECIFICATIONS ("PLIEGO DE CONDICIONES" — C1) ---------
  if (options.kind === 'specifications') {
    const specDoc =
      options.specificationsDoc ??
      buildSpecifications(budget, {
        chapterIds: options.chapterIds,
        includeLongTexts: options.includeLongText !== false,
        locale: options.locale
      });
    const normLoc = (options.locale || 'es').trim().toLowerCase();
    const specStrings = normLoc.startsWith('gl')
      ? gl.costTools.specs
      : normLoc.startsWith('en')
        ? en.costTools.specs
        : es.costTools.specs;
    const accent = tpl?.accentColor || PALETTE.accent;

    doc.startFirstPage();

    // Part I: General conditions
    if (specDoc.generalConditions && doc.canContinue) {
      if (doc.ensureSpace(9)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.2, accent));
        doc.push(textEl(doc.pad + 1.5, doc.y + 4.3, `1. ${specStrings.partGeneral}`, 2.6, PALETTE.headerInk, { bold: true }));
        doc.advance(7.5);
      }
      for (const para of specDoc.generalConditions.split(/\n{2,}/)) {
        if (!doc.canContinue) break;
        const wrapped = wrapText(para.replace(/\n/g, ' '), doc.contentW - 2, 2.25);
        emitPaginatedLines(doc, wrapped, doc.pad + 1, 2.25, 3.4, PALETTE.ink);
        doc.advance(1.6);
      }
      doc.advance(2);
    }

    // Part II: Technical specifications by chapters & items
    if (doc.canContinue) {
      const partNum = specDoc.generalConditions ? '2' : '1';
      if (doc.ensureSpace(9)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.2, accent));
        doc.push(textEl(doc.pad + 1.5, doc.y + 4.3, `${partNum}. ${specStrings.partTechnical}`, 2.6, PALETTE.headerInk, { bold: true }));
        doc.advance(7.5);
      }
    }

    for (const ch of specDoc.chapters) {
      if (!doc.canContinue) break;
      const chIndent = Math.min(3, ch.depth) * 3;
      if (doc.ensureSpace(8)) {
        doc.push(boxPoly(doc.pad + chIndent, doc.y, doc.contentW - chIndent, 5.8, ch.depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg));
        doc.push(
          textEl(
            doc.pad + chIndent + 1.5,
            doc.y + 4.0,
            truncateText(`${ch.code} — ${ch.title}`, doc.contentW - chIndent - 3, 2.45, true),
            2.45,
            accent,
            { bold: true }
          )
        );
        doc.advance(6.8);
      }
      if (ch.longText && doc.canContinue) {
        const suffix = ch.longTextBankName ? ` (${ch.longTextBankName})` : '';
        const wrapped = wrapText(`${ch.longText}${suffix}`, doc.contentW - chIndent - 3, 2.15);
        emitPaginatedLines(doc, wrapped, doc.pad + chIndent + 1.5, 2.15, 3.2, PALETTE.ink);
        doc.advance(1.2);
      }
      for (const cl of ch.clauses) {
        if (!doc.canContinue) break;
        const head = cl.sectionTitle || specStrings.clauseGeneral;
        const src = cl.bankName ? ` (${cl.bankName})` : '';
        const wrapped = wrapText(`${head}${src}: ${cl.text}`, doc.contentW - chIndent - 4, 2.1);
        emitPaginatedLines(doc, wrapped, doc.pad + chIndent + 2, 2.1, 3.15, PALETTE.ink);
        doc.advance(1.0);
      }

      for (const item of ch.items) {
        if (!doc.canContinue) break;
        const unitStr = item.unit ? ` (${item.unit})` : '';
        const headText = `${item.code}${unitStr} — ${item.summary}`;
        const headLines = wrapText(headText, doc.contentW - chIndent - 4, 2.25, true);
        if (doc.ensureSpace(headLines.length * 3.3 + 4)) {
          doc.push(lineEl(doc.pad + chIndent + 1, doc.y, doc.widthMm - doc.pad, doc.y, PALETTE.gridLight, 0.15));
          doc.advance(1.2);
          emitPaginatedLines(doc, headLines, doc.pad + chIndent + 1.5, 2.25, 3.3, PALETTE.ink, { bold: true });
          doc.advance(0.6);
        }
        if (item.longText && doc.canContinue) {
          const suffix = item.longTextBankName ? ` (${item.longTextBankName})` : '';
          const wrapped = wrapText(`${item.longText}${suffix}`, doc.contentW - chIndent - 5, 2.1);
          emitPaginatedLines(doc, wrapped, doc.pad + chIndent + 2.5, 2.1, 3.15, PALETTE.ink);
          doc.advance(0.8);
        }
        for (const cl of item.clauses) {
          if (!doc.canContinue) break;
          const label = cl.sectionTitle || specStrings.clauseGeneral;
          const src = cl.bankName ? ` (${cl.bankName})` : '';
          const wrapped = wrapText(`• ${label}${src}: ${cl.text}`, doc.contentW - chIndent - 6, 2.05);
          emitPaginatedLines(doc, wrapped, doc.pad + chIndent + 3.5, 2.05, 3.1, PALETTE.ink);
          doc.advance(0.6);
        }
        if (item.missingSpec && doc.canContinue) {
          if (doc.ensureSpace(4)) {
            doc.push(textEl(doc.pad + chIndent + 2.5, doc.y + 2.8, specStrings.noSpecNote, 1.95, PALETTE.warnInk, { italic: true }));
            doc.advance(3.6);
          }
        }
        doc.advance(1.0);
      }
    }

    // Part III: Materials & resources catalog (optional)
    if (specDoc.resources.length > 0 && doc.canContinue) {
      const partNum = specDoc.generalConditions ? '3' : '2';
      if (doc.ensureSpace(9)) {
        doc.advance(2);
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 6.2, accent));
        doc.push(textEl(doc.pad + 1.5, doc.y + 4.3, `${partNum}. ${specStrings.partResources}`, 2.6, PALETTE.headerInk, { bold: true }));
        doc.advance(7.5);
      }
      for (const res of specDoc.resources) {
        if (!doc.canContinue) break;
        const unitStr = res.unit ? ` (${res.unit})` : '';
        const headLines = wrapText(`${res.code}${unitStr} — ${res.summary}`, doc.contentW - 3, 2.2, true);
        emitPaginatedLines(doc, headLines, doc.pad + 1.5, 2.2, 3.2, accent, { bold: true });
        if (res.longText && doc.canContinue) {
          emitPaginatedLines(doc, wrapText(res.longText, doc.contentW - 5, 2.05), doc.pad + 2.5, 2.05, 3.1, PALETTE.ink);
        }
        for (const cl of res.clauses) {
          if (!doc.canContinue) break;
          const label = cl.sectionTitle || specStrings.clauseGeneral;
          emitPaginatedLines(doc, wrapText(`• ${label}: ${cl.text}`, doc.contentW - 6, 2.0), doc.pad + 3.5, 2.0, 3.05, PALETTE.ink);
        }
        doc.advance(1.2);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: specDoc.stats.itemCount, totals };
  }

  // --- 0B. CHANGE ORDERS REPORT (B1) ---------------------------------------
  if (options.kind === 'changeOrders') {
    const readLite = { budget, amounts, warnings: [], charset: 'UTF-8' as const };
    const orders = ordersOf(budget);
    const oTotals = ordersTotals(readLite);
    const accent = tpl?.accentColor || PALETTE.accent;

    const statusLabel = (status: string, applied: boolean): string => {
      if (applied) return strings.doc.ordersStatus_applied;
      if (status === 'sent') return strings.doc.ordersStatus_sent;
      if (status === 'approved') return strings.doc.ordersStatus_approved;
      if (status === 'rejected') return strings.doc.ordersStatus_rejected;
      return strings.doc.ordersStatus_draft;
    };

    const signedMoney = (v: number) => `${v > 0 ? '+' : v < 0 ? '-' : ''}${fmt.money(Math.abs(v))}`;

    doc.setColumns([
      { label: strings.doc.ordersColNumber, widthMm: 14, align: 'left' },
      { label: strings.doc.ordersColDate, widthMm: 24, align: 'left' },
      { label: strings.doc.ordersColTitle, widthMm: 78, align: 'left' },
      { label: strings.doc.ordersColStatus, widthMm: 24, align: 'left' },
      { label: strings.doc.ordersColLines, widthMm: 16, align: 'right' },
      { label: strings.doc.ordersColDelta, widthMm: 34, align: 'right' }
    ]);
    doc.startFirstPage();
    const cols = doc.columns;

    if (orders.length === 0) {
      if (doc.ensureSpace(8)) {
        doc.push(textEl(doc.pad + 1.5, doc.y + 4.5, strings.doc.ordersEmpty, 2.3, PALETTE.inkMuted, { italic: true }));
        doc.advance(7);
      }
      const pages = doc.finish();
      return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: 0, totals };
    }

    // Register rows
    for (let i = 0; i < orders.length && doc.canContinue; i++) {
      const [key, order] = orders[i];
      const delta = order.applied
        ? roundTo(order.applied.now - order.applied.before, budget.decimals.amount)
        : roundTo(oTotals.each.get(key)?.pem ?? 0, budget.decimals.amount);
      const titleLines = wrapText(order.title || `#${order.number}`, cols[2].w - 1.6, 2.25);
      const rowH = Math.max(5.4, titleLines.length * 3.2 + 2.0);
      if (!doc.ensureSpace(rowH)) break;

      if (i % 2 === 1) doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.zebraBg));
      doc.push(lineEl(doc.pad, doc.y + rowH, doc.widthMm - doc.pad, doc.y + rowH, PALETTE.gridLight, 0.14));
      doc.push(textEl(cols[0].x + 0.8, doc.y + 3.6, order.number, 2.2, accent, { bold: true }));
      doc.push(textEl(cols[1].x + 0.8, doc.y + 3.6, order.date || '', 2.1, PALETTE.inkMuted));
      titleLines.forEach((ln, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.6 + li * 3.2, ln, 2.25, PALETTE.ink, { bold: true }));
      });
      doc.push(textEl(cols[3].x + 0.8, doc.y + 3.6, statusLabel(order.status, Boolean(order.applied)), 2.1, PALETTE.ink));
      doc.push(rightTextEl(cols[4].x + cols[4].w - 0.8, doc.y + 3.6, String(order.lines.length), 2.1, PALETTE.inkMuted));
      doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + 3.6, signedMoney(delta), 2.2, delta < 0 ? PALETTE.warnInk : PALETTE.ink, { bold: true }));
      doc.advance(rowH);

      // Order notes and line-by-line detail
      const trial = order.applied ? null : tryOrder(readLite, order);
      if (order.note.trim() && doc.canContinue) {
        emitPaginatedLines(doc, wrapText(order.note.trim(), doc.contentW - 10, 2.0), cols[1].x + 0.8, 2.0, 3.0, PALETTE.inkMuted, { italic: true });
        doc.advance(0.6);
      }
      for (let li = 0; li < order.lines.length && doc.canContinue; li++) {
        const ln = order.lines[li];
        const problem = trial?.lines[li]?.problem ?? null;
        const desc =
          ln.kind === 'new'
            ? `${strings.doc.ordersLineNew}: ${ln.code || '—'} · ${ln.summary} (${fmt.num(ln.quantity)} ${ln.unit} × ${fmt.price(ln.price)})`
            : `${ln.code} · ${ln.summary}` +
              (ln.quantity !== 0 ? ` · ${strings.doc.ordersLineDelta.replace('{qty}', `${ln.quantity > 0 ? '+' : ''}${fmt.num(ln.quantity)}`)}` : '') +
              (ln.price !== null ? ` · ${strings.doc.ordersLinePrice.replace('{price}', fmt.price(ln.price))}` : '');
        const tag = problem ? ` [${strings.doc.ordersLineProblem}]` : '';
        emitPaginatedLines(
          doc,
          wrapText(`• ${desc}${tag}`, doc.contentW - 12, 1.95),
          cols[1].x + 1.5,
          1.95,
          2.9,
          problem ? PALETTE.warnInk : PALETTE.ink
        );
      }
      doc.advance(1.2);
    }

    // Executive totals box
    if (doc.canContinue) {
      const kpis: Array<{ label: string; value: string; bold?: boolean; hi?: boolean }> = [
        { label: strings.doc.ordersPemNow, value: fmt.money(oTotals.now), bold: true },
        { label: strings.doc.ordersAppliedDelta, value: signedMoney(oTotals.applied) },
        { label: strings.doc.ordersPemApproved, value: fmt.money(oTotals.approved), bold: true },
        { label: strings.doc.ordersPemPending, value: fmt.money(oTotals.pending), bold: true, hi: true }
      ];
      const rH = 5.4;
      if (doc.ensureSpace(kpis.length * rH + 10)) {
        doc.advance(2.5);
        for (const row of kpis) {
          doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rH, row.hi ? PALETTE.totalBg : row.bold ? PALETTE.subChapterBg : PALETTE.bg, PALETTE.grid, 0.15));
          doc.push(textEl(doc.pad + 1.5, doc.y + 3.7, row.label, 2.25, PALETTE.ink, { bold: row.bold }));
          doc.push(rightTextEl(doc.widthMm - doc.pad - 1.5, doc.y + 3.7, row.value, 2.25, PALETTE.ink, { bold: row.bold }));
          doc.advance(rH);
        }
        if (oTotals.unfit > 0 && doc.ensureSpace(6)) {
          doc.advance(1.5);
          const warn = strings.doc.ordersUnfitWarn.replace('{count}', String(oTotals.unfit));
          emitPaginatedLines(doc, wrapText(warn, doc.contentW - 2, 2.05), doc.pad + 1, 2.05, 3.0, PALETTE.warnInk, { bold: true });
        }
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: orders.length, totals };
  }

  // --- 1. SUMMARY BY CHAPTERS ----------------------------------------------
  if (options.kind === 'summary') {
    let runningPem = 0;
    doc.setColumns(
      [
        { label: colLabel('code', strings.doc.colCode), widthMm: 26, align: 'left', hidden: !showCol('showCode') },
        { label: colLabel('description', strings.doc.colDescription), widthMm: 108, align: 'left' },
        { label: colLabel('amount', strings.doc.colAmount), widthMm: 34, align: 'right', hidden: !showCol('showAmount') },
        { label: colLabel('share', strings.doc.colShare), widthMm: 22, align: 'right', hidden: !showCol('showShare') }
      ],
      {
        enabled: true,
        renderCells: (baseY, cols, label) => [
          textEl(cols[1].x + 0.8, baseY, label, 2.3, PALETTE.ink, { bold: true, italic: true }),
          cellRightText(cols[2], 0.8, baseY, fmt.money(roundTo(runningPem, budget.decimals.amount)), 2.3, PALETTE.ink, { bold: true })
        ].filter(Boolean)
      }
    );
    doc.startFirstPage();
    const cols = doc.columns;

    for (let i = 0; i < selectedChapters.length && doc.canContinue; i++) {
      const ch = selectedChapters[i];
      const chAmt = amounts.items.get(ch.id)?.amount ?? 0;
      const chTitle = titleOf(budget, ch.concept) || ch.code;
      const descLines = wrapText(chTitle, cols[1].w - 1.6, 2.4);
      const rowH = Math.max(5.6, descLines.length * 3.4 + 2.2);
      if (!doc.ensureSpace(rowH)) break;

      if (i % 2 === 1) doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.zebraBg));
      doc.push(lineEl(doc.pad, doc.y + rowH, doc.widthMm - doc.pad, doc.y + rowH, PALETTE.gridLight, 0.14));
      const codeEl = codeCell(cols[0], 0.8, doc.y + 3.8, ch.code, 2.4, PALETTE.ink, { bold: true });
      if (codeEl) doc.push(codeEl);
      descLines.forEach((line, li) => {
        doc.push(textEl(cols[1].x + 0.8, doc.y + 3.8 + li * 3.4, line, 2.4, PALETTE.ink));
      });
      const amtEl = cellRightText(cols[2], 0.8, doc.y + 3.8, fmt.money(chAmt), 2.4, PALETTE.ink);
      if (amtEl) doc.push(amtEl);
      const share = totals.pem !== 0 ? fmt.pct(chAmt / totals.pem) : '';
      const shareEl = cellRightText(cols[3], 0.8, doc.y + 3.8, share, 2.3, PALETTE.inkMuted);
      if (shareEl) doc.push(shareEl);
      runningPem += chAmt;
      doc.advance(rowH);
    }

    if (doc.canContinue && selectedChapters.length > 0) {
      emitTotalsBlock(doc, budget, amounts, totals, fmt, strings, options.locale, true);
    }
    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: selectedChapters.length, totals };
  }

  // --- 2. MEASUREMENTS & 3. BUDGET WITH MEASUREMENTS -----------------------
  if (options.kind === 'measurements' || options.kind === 'budget') {
    const isBudget = options.kind === 'budget';
    const { nodes, leafCount } = flattenChapters(selectedChapters);
    let runningAmt = 0;

    if (isBudget) {
      doc.setColumns(
        [
          { label: colLabel('code', strings.doc.colCode), widthMm: 22, align: 'left', hidden: !showCol('showCode') },
          { label: colLabel('unit', strings.doc.colUnit), widthMm: 12, align: 'left', hidden: !showCol('showUnit') },
          { label: colLabel('description', strings.doc.colDescription), widthMm: 86, align: 'left' },
          { label: colLabel('quantity', strings.doc.colQuantity), widthMm: 22, align: 'right', hidden: !showCol('showQuantity') },
          { label: colLabel('price', strings.doc.colPrice), widthMm: 22, align: 'right', hidden: !showCol('showPrice') },
          { label: colLabel('amount', strings.doc.colAmount), widthMm: 26, align: 'right', hidden: !showCol('showAmount') }
        ],
        {
          enabled: true,
          renderCells: (baseY, cols, label) => [
            textEl(cols[2].x + 0.8, baseY, label, 2.2, PALETTE.ink, { bold: true, italic: true }),
            cellRightText(cols[5], 0.8, baseY, fmt.money(roundTo(runningAmt, budget.decimals.amount)), 2.2, PALETTE.ink, { bold: true })
          ].filter(Boolean)
        }
      );
    } else {
      const hideDims = !showCol('showDims');
      doc.setColumns([
        { label: colLabel('code', strings.doc.colCode), widthMm: 24, align: 'left', hidden: !showCol('showCode') },
        { label: colLabel('unit', strings.doc.colUnit), widthMm: 12, align: 'left', hidden: !showCol('showUnit') },
        { label: colLabel('description', strings.doc.colDescription), widthMm: 78, align: 'left' },
        { label: strings.doc.colUnits, widthMm: 14, align: 'right', hidden: hideDims },
        { label: strings.doc.colLength, widthMm: 14, align: 'right', hidden: hideDims },
        { label: strings.doc.colWidth, widthMm: 14, align: 'right', hidden: hideDims },
        { label: strings.doc.colHeight, widthMm: 14, align: 'right', hidden: hideDims },
        { label: colLabel('quantity', strings.doc.colPartial), widthMm: 20, align: 'right', hidden: !showCol('showQuantity') }
      ]);
    }
    doc.startFirstPage();
    const cols = doc.columns;
    const chapterStack: Array<{ item: BudgetItem; depth: number }> = [];

    const closeChaptersToDepth = (targetDepth: number): void => {
      while (chapterStack.length > 0 && chapterStack[chapterStack.length - 1].depth >= targetDepth && doc.canContinue) {
        const closed = chapterStack.pop()!;
        if (!isBudget) continue;
        const chAmt = amounts.items.get(closed.item.id)?.amount ?? 0;
        const rowH = 5.4;
        if (!doc.ensureSpace(rowH)) return;
        const bg = closed.depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, bg, PALETTE.border, 0.16));
        const label = strings.doc.chapterTotal.replace('{code}', closed.item.code);
        doc.push(textEl(cols[2].x + 0.8, doc.y + rowH - 1.6, truncateText(label, cols[2].w + cols[3].w + cols[4].w - 2, 2.2, true), 2.2, PALETTE.ink, { bold: true }));
        const chAmtEl = cellRightText(cols[5], 0.8, doc.y + rowH - 1.6, fmt.money(chAmt), 2.2, PALETTE.ink, { bold: true });
        if (chAmtEl) doc.push(chAmtEl);
        doc.advance(rowH + 1.0);
      }
    };

    for (let ni = 0; ni < nodes.length && doc.canContinue; ni++) {
      const { item, depth } = nodes[ni];
      closeChaptersToDepth(depth);
      if (!doc.canContinue) break;

      if (item.chapter) {
        const chTitle = titleOf(budget, item.concept) || item.code;
        const indent = Math.min(depth * 3, 12);
        const headText = `${item.code}  ${chTitle}`;
        const headLines = wrapText(headText, doc.contentW - 2 - indent, 2.5, true);
        const chH = Math.max(5.8, headLines.length * 3.5 + 2.2);
        // Keep chapter header with at least one following row (prevent orphan heading at bottom of page).
        if (!doc.ensureSpace(chH + 6.0)) break;
        const bg = depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, chH, bg, PALETTE.border, 0.16));
        headLines.forEach((line, li) => {
          doc.push(textEl(doc.pad + 1.0 + indent, doc.y + 3.9 + li * 3.5, line, 2.5, PALETTE.ink, { bold: true }));
        });
        doc.advance(chH);
        chapterStack.push({ item, depth });
        continue;
      }

      // Leaf item
      const concept = conceptOf(budget, item.concept);
      const summary = titleOf(budget, item.concept) || item.code;
      const unit = concept?.unit ?? '';
      const isPercent = amounts.percentItems.has(item.id);
      const itemAmt = amounts.items.get(item.id) ?? { price: 0, amount: 0 };

      const descCol = cols[2];
      const summaryLines = wrapText(summary, descCol.w - 1.6, 2.3, true);
      const headH = Math.max(5.2, summaryLines.length * 3.2 + 1.8);
      if (!doc.ensureSpace(headH)) break;

      doc.push(lineEl(doc.pad, doc.y, doc.widthMm - doc.pad, doc.y, PALETTE.gridLight, 0.14));
      const codeEl = codeCell(cols[0], 0.8, doc.y + 3.5, item.code, 2.2, accent, { bold: true });
      if (codeEl) doc.push(codeEl);
      const unitEl = cellText(cols[1], 0.6, doc.y + 3.5, unit, 2.2, PALETTE.inkMuted);
      if (unitEl) doc.push(unitEl);
      summaryLines.forEach((line, li) => {
        doc.push(textEl(descCol.x + 0.8, doc.y + 3.5 + li * 3.2, line, 2.3, PALETTE.ink, { bold: true }));
      });

      if (isBudget) {
        const qtyLabel = isPercent ? fmt.rate(item.quantity) : fmt.num(item.quantity);
        const qEl = cellRightText(cols[3], 0.8, doc.y + 3.5, qtyLabel, 2.2, PALETTE.ink);
        const pEl = cellRightText(cols[4], 0.8, doc.y + 3.5, fmt.price(itemAmt.price), 2.2, PALETTE.ink);
        const aEl = cellRightText(cols[5], 0.8, doc.y + 3.5, fmt.money(itemAmt.amount), 2.2, PALETTE.ink, { bold: true });
        if (qEl) doc.push(qEl);
        if (pEl) doc.push(pEl);
        if (aEl) doc.push(aEl);
        runningAmt += itemAmt.amount;
      } else if (item.lines.length === 0) {
        // Measurements report with total-only item
        const mEl = cellRightText(cols[7], 0.8, doc.y + 3.5, fmt.num(item.quantity), 2.2, PALETTE.ink, { bold: true });
        if (mEl) doc.push(mEl);
      }
      doc.advance(headH);

      // Long text (paginated safely across pages if huge)
      if (includeLongText && concept?.text) {
        const trimmedLong = concept.text.trim();
        if (trimmedLong && trimmedLong !== summary.trim()) {
          const longW = isBudget ? cols[2].w + cols[3].w - 2.0 : cols[2].w + cols[3].w + cols[4].w - 2.0;
          const longLines = wrapText(trimmedLong, longW, 2.05);
          emitPaginatedLines(doc, longLines, descCol.x + 0.8, 2.05, 2.9, PALETTE.inkMuted, { bottomGap: 0.8 });
        }
      }

      // Measurement lines (always in `measurements`; optional in `budget`)
      const showLines = !isBudget || includeMeasurementLines;
      if (showLines && item.lines.length > 0 && doc.canContinue) {
        let partialAcc = 0;
        let cumAcc = 0;
        for (let li = 0; li < item.lines.length && doc.canContinue; li++) {
          const ml = item.lines[li];
          const val = lineValue(ml);
          let displayVal = 0;
          let label = ml.comment || '';
          let isSub = false;
          if (ml.kind === 'partial') {
            displayVal = roundTo(partialAcc, budget.decimals.lineQuantity);
            partialAcc = 0;
            label = label || strings.doc.subtotalLine;
            isSub = true;
          } else if (ml.kind === 'cumulative') {
            displayVal = roundTo(cumAcc, budget.decimals.lineQuantity);
            label = label || strings.doc.cumulativeLine;
            isSub = true;
          } else {
            const rounded = val === null ? 0 : roundTo(val, budget.decimals.lineQuantity);
            displayVal = rounded;
            partialAcc += rounded;
            cumAcc += rounded;
            if (ml.kind === 'formula' && ml.formula) {
              const fNote = strings.doc.formulaLabel.replace('{formula}', ml.formula);
              label = label ? `${label} (${fNote})` : fNote;
            }
          }

          const lineH = 4.1;
          if (!doc.ensureSpace(lineH)) break;
          if (isSub) {
            doc.push(boxPoly(descCol.x, doc.y, doc.widthMm - doc.pad - descCol.x, lineH, PALETTE.zebraBg));
          }

          if (!isBudget) {
            doc.push(textEl(cols[2].x + 1.6, doc.y + 3.0, truncateText(label, cols[2].w - 2.2, 2.0, isSub), 2.0, isSub ? PALETTE.ink : PALETTE.inkMuted, { italic: isSub }));
            if (!isSub) {
              const d0 = cellRightText(cols[3], 0.6, doc.y + 3.0, fmt.dim(ml.dims[0]), 2.0, PALETTE.inkMuted);
              const d1 = cellRightText(cols[4], 0.6, doc.y + 3.0, fmt.dim(ml.dims[1]), 2.0, PALETTE.inkMuted);
              const d2 = cellRightText(cols[5], 0.6, doc.y + 3.0, fmt.dim(ml.dims[2]), 2.0, PALETTE.inkMuted);
              const d3 = cellRightText(cols[6], 0.6, doc.y + 3.0, fmt.dim(ml.dims[3]), 2.0, PALETTE.inkMuted);
              if (d0) doc.push(d0);
              if (d1) doc.push(d1);
              if (d2) doc.push(d2);
              if (d3) doc.push(d3);
            }
            const partEl = cellRightText(cols[7], 0.8, doc.y + 3.0, fmt.num(displayVal, budget.decimals.lineQuantity), 2.0, isSub ? PALETTE.ink : PALETTE.inkMuted, { bold: isSub });
            if (partEl) doc.push(partEl);
          } else {
            const dimsText = isSub
              ? ''
              : ml.dims.map((d) => (d === null ? '' : fmt.dim(d))).filter(Boolean).join(' x ');
            const fullComment = dimsText ? `${label ? `${label}  ` : ''}[${dimsText}]` : label;
            doc.push(textEl(cols[2].x + 1.6, doc.y + 3.0, truncateText(fullComment, cols[2].w - 2.2, 1.95, isSub), 1.95, PALETTE.inkMuted, { italic: isSub }));
            const qEl = cellRightText(cols[3], 0.8, doc.y + 3.0, fmt.num(displayVal, budget.decimals.lineQuantity), 1.95, PALETTE.inkMuted, { bold: isSub });
            if (qEl) doc.push(qEl);
          }
          doc.advance(lineH);
        }

        // Factor note or item measurement subtotal line
        if (item.factor !== undefined && doc.canContinue) {
          const fRowH = 4.2;
          if (doc.ensureSpace(fRowH)) {
            const fText = strings.doc.factorApplied
              .replace('{factor}', fmt.plain(item.factor))
              .replace('{measured}', fmt.num(item.measured ?? item.quantity));
            doc.push(textEl(descCol.x + 1.6, doc.y + 3.0, truncateText(fText, descCol.w - 2.0, 2.0), 2.0, PALETTE.accent, { italic: true }));
            if (!isBudget) {
              const qEl = cellRightText(cols[7], 0.8, doc.y + 3.0, fmt.num(item.quantity), 2.1, PALETTE.ink, { bold: true });
              if (qEl) doc.push(qEl);
            }
            doc.advance(fRowH);
          }
        } else if (!isBudget && doc.canContinue) {
          const totRowH = 4.4;
          if (doc.ensureSpace(totRowH)) {
            const ruleLeft = cols[6].w > 0 ? cols[6].x : cols[7].w > 0 ? cols[7].x : descCol.x;
            doc.push(lineEl(ruleLeft, doc.y + 0.3, doc.widthMm - doc.pad, doc.y + 0.3, PALETTE.border, 0.16));
            if (cols[6].w > 0) {
              doc.push(rightTextEl(cols[6].x + cols[6].w - 0.8, doc.y + 3.2, strings.doc.itemTotal, 2.0, PALETTE.ink, { bold: true }));
            }
            const tEl = cellRightText(cols[7], 0.8, doc.y + 3.2, fmt.num(item.quantity), 2.1, PALETTE.ink, { bold: true });
            if (tEl) doc.push(tEl);
            doc.advance(totRowH);
          }
        }
      } else if (item.factor !== undefined && doc.canContinue) {
        const fRowH = 4.0;
        if (doc.ensureSpace(fRowH)) {
          const fText = strings.doc.factorApplied
            .replace('{factor}', fmt.plain(item.factor))
            .replace('{measured}', fmt.num(item.measured ?? item.quantity));
          doc.push(textEl(descCol.x + 1.6, doc.y + 2.9, truncateText(fText, descCol.w - 2.0, 1.95), 1.95, PALETTE.accent, { italic: true }));
          doc.advance(fRowH);
        }
      }

      emitConceptAttachments(doc, item.concept, options, strings, descCol.x + 0.8);
    }

    closeChaptersToDepth(0);
    if (isBudget && doc.canContinue && leafCount > 0) {
      emitTotalsBlock(doc, budget, amounts, totals, fmt, strings, options.locale, true);
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: leafCount, totals };
  }

  // --- 4. CUADRO DE PRECIOS Nº 1 (FIGURES & WORDS) -------------------------
  if (options.kind === 'priceTable1') {
    const { nodes, leafCount } = flattenChapters(selectedChapters);
    doc.setColumns([
      { label: colLabel('code', strings.doc.colCode), widthMm: 26, align: 'left', hidden: !showCol('showCode') },
      { label: colLabel('unit', strings.doc.colUnit), widthMm: 14, align: 'left', hidden: !showCol('showUnit') },
      { label: colLabel('description', strings.doc.colDescription), widthMm: 120, align: 'left' },
      { label: colLabel('price', strings.doc.colPrice), widthMm: 30, align: 'right', hidden: !showCol('showPrice') }
    ]);
    doc.startFirstPage();
    const cols = doc.columns;

    for (let ni = 0; ni < nodes.length && doc.canContinue; ni++) {
      const { item, depth } = nodes[ni];
      if (item.chapter) {
        const chTitle = titleOf(budget, item.concept) || item.code;
        const headLines = wrapText(`${item.code}  ${chTitle}`, doc.contentW - 2, 2.5, true);
        const chH = Math.max(5.8, headLines.length * 3.5 + 2.0);
        if (!doc.ensureSpace(chH + 8.0)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, chH, depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg, PALETTE.border, 0.16));
        headLines.forEach((line, li) => {
          doc.push(textEl(doc.pad + 1.0, doc.y + 3.9 + li * 3.5, line, 2.5, PALETTE.ink, { bold: true }));
        });
        doc.advance(chH);
        continue;
      }

      const concept = conceptOf(budget, item.concept);
      const summary = titleOf(budget, item.concept) || item.code;
      const unit = concept?.unit ?? '';
      const isPercent = amounts.percentItems.has(item.id);
      const price = amounts.items.get(item.id)?.price ?? 0;

      const summaryLines = wrapText(summary, cols[2].w - 1.6, 2.35, true);
      const wordsText = isPercent
        ? strings.doc.percentItemNote.replace('{rate}', fmt.plain(roundTo(item.quantity * 100, 4)))
        : strings.doc.priceInWordsPrefix.replace(
            '{words}',
            amountInWords(price, { currency: budget.currency, decimals: budget.decimals.itemPrice, locale: options.locale }).toUpperCase()
          );
      const wordsLines = wrapText(wordsText, cols[2].w + cols[3].w - 2.0, 2.15, true);

      const headH = Math.max(5.2, summaryLines.length * 3.3 + 1.6);
      const minBlockH = headH + Math.min(wordsLines.length, 2) * 3.2 + 1.5;
      if (!doc.ensureSpace(minBlockH)) break;

      doc.push(lineEl(doc.pad, doc.y, doc.widthMm - doc.pad, doc.y, PALETTE.grid, 0.15));
      const codeEl = codeCell(cols[0], 0.8, doc.y + 3.6, item.code, 2.25, accent, { bold: true });
      if (codeEl) doc.push(codeEl);
      const unitEl = cellText(cols[1], 0.6, doc.y + 3.6, unit, 2.25, PALETTE.inkMuted);
      if (unitEl) doc.push(unitEl);
      summaryLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.6 + li * 3.3, line, 2.35, PALETTE.ink, { bold: true }));
      });
      const priceLabel = isPercent ? fmt.rate(item.quantity) : fmt.price(price);
      const priceEl = cellRightText(cols[3], 0.8, doc.y + 3.6, priceLabel, 2.35, PALETTE.ink, { bold: true });
      if (priceEl) doc.push(priceEl);
      doc.advance(headH);

      if (includeLongText && concept?.text) {
        const trimmedLong = concept.text.trim();
        if (trimmedLong && trimmedLong !== summary.trim()) {
          const longLines = wrapText(trimmedLong, cols[2].w - 1.6, 2.05);
          emitPaginatedLines(doc, longLines, cols[2].x + 0.8, 2.05, 2.9, PALETTE.inkMuted, { bottomGap: 0.6 });
        }
      }

      if (showPriceInWords) {
        emitPaginatedLines(doc, wordsLines, cols[2].x + 0.8, 2.15, 3.2, accent, { bold: true, bottomGap: 1.4 });
      }
      emitConceptAttachments(doc, item.concept, options, strings, cols[2].x + 0.8);
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: leafCount, totals };
  }

  // --- 5. CUADRO DE PRECIOS Nº 2 (BREAKDOWN BY CATEGORY) -------------------
  if (options.kind === 'priceTable2') {
    const { nodes, leafCount } = flattenChapters(selectedChapters);
    const bdCache = new Map<string, { lines: BreakdownAmount[]; direct: number }>();

    doc.setColumns([
      { label: colLabel('code', strings.doc.colCode), widthMm: 22, align: 'left', hidden: !showCol('showCode') },
      { label: colLabel('unit', strings.doc.colUnit), widthMm: 10, align: 'left', hidden: !showCol('showUnit') },
      { label: colLabel('description', strings.doc.colDescription), widthMm: 62, align: 'left' },
      { label: strings.doc.resLabour, widthMm: 18, align: 'right' },
      { label: strings.doc.resMachinery, widthMm: 18, align: 'right' },
      { label: strings.doc.resMaterials, widthMm: 18, align: 'right' },
      { label: strings.doc.resOther, widthMm: 20, align: 'right' },
      { label: colLabel('price', strings.doc.colPrice), widthMm: 22, align: 'right', hidden: !showCol('showPrice') }
    ]);
    doc.startFirstPage();
    const cols = doc.columns;

    for (let ni = 0; ni < nodes.length && doc.canContinue; ni++) {
      const { item, depth } = nodes[ni];
      if (item.chapter) {
        const chTitle = titleOf(budget, item.concept) || item.code;
        const headLines = wrapText(`${item.code}  ${chTitle}`, doc.contentW - 2, 2.4, true);
        const chH = Math.max(5.5, headLines.length * 3.4 + 1.8);
        if (!doc.ensureSpace(chH + 6.0)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, chH, depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg, PALETTE.border, 0.16));
        headLines.forEach((line, li) => {
          doc.push(textEl(doc.pad + 1.0, doc.y + 3.7 + li * 3.4, line, 2.4, PALETTE.ink, { bold: true }));
        });
        doc.advance(chH);
        continue;
      }

      const concept = conceptOf(budget, item.concept);
      const summary = titleOf(budget, item.concept) || item.code;
      const isPercent = amounts.percentItems.has(item.id);
      const p2 = summarizePriceTable2(budget, amounts, item, bdCache);
      const otherPlusExtras = roundTo(p2.other + p2.percent + p2.indirect, budget.decimals.breakdownAmount);

      const summaryLines = wrapText(summary, cols[2].w - 1.4, 2.15, true);
      const noteText = isPercent
        ? strings.doc.percentItemNote.replace('{rate}', fmt.plain(roundTo(item.quantity * 100, 4)))
        : !p2.hasBreakdown
          ? strings.doc.noBreakdown
          : p2.writtenDiffers
            ? strings.doc.writtenPriceNote.replace('{breakdown}', fmt.price(roundTo(p2.direct + p2.indirect, budget.decimals.itemPrice)))
            : p2.indirect !== 0
              ? `${strings.doc.indirectCost.replace('{rate}', fmt.plain(budget.rates.indirect))}: ${fmt.money(p2.indirect, budget.decimals.breakdownAmount)}`
              : '';
      const rowH = Math.max(5.2, summaryLines.length * 3.0 + (noteText ? 3.2 : 0) + 1.8);
      if (!doc.ensureSpace(rowH)) break;

      doc.push(lineEl(doc.pad, doc.y + rowH, doc.widthMm - doc.pad, doc.y + rowH, PALETTE.gridLight, 0.14));
      const codeEl = codeCell(cols[0], 0.6, doc.y + 3.4, item.code, 2.1, accent, { bold: true });
      if (codeEl) doc.push(codeEl);
      const unitEl = cellText(cols[1], 0.4, doc.y + 3.4, concept?.unit ?? '', 2.1, PALETTE.inkMuted);
      if (unitEl) doc.push(unitEl);
      summaryLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.6, doc.y + 3.4 + li * 3.0, line, 2.15, PALETTE.ink, { bold: true }));
      });
      if (noteText) {
        doc.push(
          textEl(
            cols[2].x + 0.6,
            doc.y + 3.4 + summaryLines.length * 3.0,
            truncateText(noteText, cols[2].w + cols[3].w - 1.4, 1.9),
            1.9,
            PALETTE.inkMuted,
            { italic: true }
          )
        );
      }

      if (!isPercent && p2.hasBreakdown) {
        doc.push(rightTextEl(cols[3].x + cols[3].w - 0.6, doc.y + 3.4, fmt.money(p2.labour, budget.decimals.breakdownAmount), 2.0, PALETTE.ink));
        doc.push(rightTextEl(cols[4].x + cols[4].w - 0.6, doc.y + 3.4, fmt.money(p2.machinery, budget.decimals.breakdownAmount), 2.0, PALETTE.ink));
        doc.push(rightTextEl(cols[5].x + cols[5].w - 0.6, doc.y + 3.4, fmt.money(p2.materials, budget.decimals.breakdownAmount), 2.0, PALETTE.ink));
        doc.push(rightTextEl(cols[6].x + cols[6].w - 0.6, doc.y + 3.4, fmt.money(otherPlusExtras, budget.decimals.breakdownAmount), 2.0, PALETTE.ink));
      }
      const totalLabel = isPercent ? fmt.rate(item.quantity) : fmt.price(p2.unitPrice);
      const priceEl = cellRightText(cols[7], 0.6, doc.y + 3.4, totalLabel, 2.15, PALETTE.ink, { bold: true });
      if (priceEl) doc.push(priceEl);
      doc.advance(rowH);
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: leafCount, totals };
  }

  // --- 6. PRICE JUSTIFICATION (FULL ANALYTICAL BREAKDOWN) ------------------
  if (options.kind === 'priceJustification') {
    const { nodes, leafCount } = flattenChapters(selectedChapters);
    const bdCache = new Map<string, { lines: BreakdownAmount[]; direct: number }>();
    const yieldDec = Math.abs(budget.decimals.yield);
    const bdDec = Math.abs(budget.decimals.breakdownAmount);

    doc.setColumns([
      { label: colLabel('code', strings.doc.colCode), widthMm: 24, align: 'left', hidden: !showCol('showCode') },
      { label: colLabel('unit', strings.doc.colUnit), widthMm: 12, align: 'left', hidden: !showCol('showUnit') },
      { label: colLabel('description', strings.doc.colDescription), widthMm: 86, align: 'left' },
      { label: strings.doc.colYield, widthMm: 22, align: 'right' },
      { label: colLabel('price', strings.doc.colPrice), widthMm: 22, align: 'right', hidden: !showCol('showPrice') },
      { label: colLabel('amount', strings.doc.colAmount), widthMm: 24, align: 'right', hidden: !showCol('showAmount') }
    ]);
    doc.startFirstPage();
    const cols = doc.columns;

    for (let ni = 0; ni < nodes.length && doc.canContinue; ni++) {
      const { item, depth } = nodes[ni];
      if (item.chapter) {
        const chTitle = titleOf(budget, item.concept) || item.code;
        const headLines = wrapText(`${item.code}  ${chTitle}`, doc.contentW - 2, 2.45, true);
        const chH = Math.max(5.6, headLines.length * 3.4 + 1.8);
        if (!doc.ensureSpace(chH + 8.0)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, chH, depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg, PALETTE.border, 0.16));
        headLines.forEach((line, li) => {
          doc.push(textEl(doc.pad + 1.0, doc.y + 3.8 + li * 3.4, line, 2.45, PALETTE.ink, { bold: true }));
        });
        doc.advance(chH);
        continue;
      }

      const concept = conceptOf(budget, item.concept);
      const summary = titleOf(budget, item.concept) || item.code;
      const unit = concept?.unit ?? '';
      const isPercent = amounts.percentItems.has(item.id);
      const finalPrice = amounts.items.get(item.id)?.price ?? 0;

      const summaryLines = wrapText(summary, cols[2].w + cols[3].w - 1.6, 2.3, true);
      const headH = Math.max(5.4, summaryLines.length * 3.2 + 1.8);
      if (!doc.ensureSpace(headH + 5.0)) break;

      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, headH, PALETTE.zebraBg, PALETTE.grid, 0.14));
      const codeEl = codeCell(cols[0], 0.8, doc.y + 3.6, item.code, 2.2, accent, { bold: true });
      if (codeEl) doc.push(codeEl);
      const unitEl = cellText(cols[1], 0.6, doc.y + 3.6, unit, 2.2, PALETTE.inkMuted);
      if (unitEl) doc.push(unitEl);
      summaryLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.6 + li * 3.2, line, 2.3, PALETTE.ink, { bold: true }));
      });
      const headPriceEl = cellRightText(
        cols[5],
        0.8,
        doc.y + 3.6,
        isPercent ? fmt.rate(item.quantity) : fmt.price(finalPrice),
        2.3,
        PALETTE.ink,
        { bold: true }
      );
      if (headPriceEl) doc.push(headPriceEl);
      doc.advance(headH);

      if (isPercent) {
        if (doc.ensureSpace(4.2)) {
          const note = strings.doc.percentItemNote.replace('{rate}', fmt.plain(roundTo(item.quantity * 100, 4)));
          doc.push(textEl(cols[2].x + 1.2, doc.y + 3.0, truncateText(note, doc.contentW - 30, 2.0), 2.0, PALETTE.inkMuted, { italic: true }));
          doc.advance(4.6);
        }
        continue;
      }

      if (!concept || concept.breakdown.length === 0) {
        if (doc.ensureSpace(4.2)) {
          doc.push(textEl(cols[2].x + 1.2, doc.y + 3.0, strings.doc.noBreakdown, 2.0, PALETTE.inkMuted, { italic: true }));
          doc.advance(4.6);
        }
        continue;
      }

      let bd = bdCache.get(item.concept);
      if (!bd) {
        bd = breakdownAmounts(budget, item.concept);
        bdCache.set(item.concept, bd);
      }

      for (let bi = 0; bi < bd.lines.length && doc.canContinue; bi++) {
        const bl = bd.lines[bi];
        const resConcept = conceptOf(budget, bl.line.code);
        const resTitle = titleOf(budget, bl.line.code) || bl.line.code;
        const factorNote = bl.line.factor !== 1 ? ` (×${fmt.plain(bl.line.factor)})` : '';
        const resLines = wrapText(`${resTitle}${factorNote}`, cols[2].w - 2.0, 2.05);
        const rH = Math.max(4.2, resLines.length * 2.9 + 1.2);
        if (!doc.ensureSpace(rH)) break;
        const rCodeEl = codeCell(cols[0], 1.8, doc.y + 3.0, resConcept?.code ?? bl.line.code, 2.0, PALETTE.inkMuted);
        if (rCodeEl) doc.push(rCodeEl);
        const rUnitEl = cellText(cols[1], 0.6, doc.y + 3.0, resConcept?.unit ?? (bl.percent ? '%' : ''), 2.0, PALETTE.inkMuted);
        if (rUnitEl) doc.push(rUnitEl);
        resLines.forEach((line, li) => {
          doc.push(textEl(cols[2].x + 1.2, doc.y + 3.0 + li * 2.9, line, 2.05, PALETTE.ink));
        });
        const qtyStr = bl.percent ? fmt.rate(bl.quantity) : fmt.num(bl.quantity, yieldDec);
        doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.0, qtyStr, 2.0, PALETTE.ink));
        const rPriceEl = cellRightText(cols[4], 0.8, doc.y + 3.0, fmt.money(bl.price, bdDec), 2.0, PALETTE.ink);
        if (rPriceEl) doc.push(rPriceEl);
        const rAmtEl = cellRightText(cols[5], 0.8, doc.y + 3.0, fmt.money(bl.amount, bdDec), 2.0, PALETTE.ink);
        if (rAmtEl) doc.push(rAmtEl);
        doc.advance(rH);
      }

      // Direct cost, indirect costs, and final unit price footer
      const indirectAmt = amounts.basis.addIndirect
        ? roundTo((bd.direct * budget.rates.indirect) / 100, bdDec)
        : 0;
      const footRows: Array<{ label: string; value: string; bold?: boolean }> = [
        { label: strings.doc.directCost, value: fmt.money(bd.direct, bdDec) }
      ];
      if (indirectAmt !== 0 || (amounts.basis.addIndirect && budget.rates.indirect !== 0)) {
        footRows.push({
          label: strings.doc.indirectCost.replace('{rate}', fmt.plain(budget.rates.indirect)),
          value: fmt.money(indirectAmt, bdDec)
        });
      }
      footRows.push({ label: strings.doc.unitPrice, value: fmt.price(finalPrice), bold: true });

      if (doc.ensureSpace(footRows.length * 4.1 + 1.5)) {
        const footRightX = doc.widthMm - doc.pad - 0.8;
        const footLabelX = cols[4].w > 0 ? cols[4].x + cols[4].w - 0.8 : footRightX - 24;
        doc.push(lineEl(cols[3].x, doc.y + 0.2, doc.widthMm - doc.pad, doc.y + 0.2, PALETTE.border, 0.16));
        for (const fr of footRows) {
          doc.push(rightTextEl(footLabelX, doc.y + 3.0, fr.label, 2.05, PALETTE.ink, { bold: fr.bold }));
          doc.push(rightTextEl(footRightX, doc.y + 3.0, fr.value, 2.05, PALETTE.ink, { bold: fr.bold }));
          doc.advance(4.0);
        }
        if (
          amounts.basis.from === 'written' &&
          Math.abs(roundTo(bd.direct + indirectAmt, budget.decimals.itemPrice) - finalPrice) > 0.011
        ) {
          if (doc.ensureSpace(3.8)) {
            const note = strings.doc.writtenPriceNote.replace(
              '{breakdown}',
              fmt.price(roundTo(bd.direct + indirectAmt, budget.decimals.itemPrice))
            );
            doc.push(textEl(cols[2].x + 1.2, doc.y + 2.8, truncateText(note, doc.contentW - 30, 1.9), 1.9, PALETTE.warnInk, { italic: true }));
            doc.advance(3.6);
          }
        }
        emitConceptAttachments(doc, item.concept, options, strings, cols[2].x + 1.2);
        doc.advance(1.2);
      }
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: leafCount, totals };
  }

  // --- 7. LIST OF RESOURCES ------------------------------------------------
  if (options.kind === 'resources') {
    const resourcesSummary = collectBudgetResources(budget, amounts, options.chapterIds);
    let runningDirect = 0;

    const categoryLabel = (cat: ResourceCategory): string => {
      switch (cat) {
        case 'labour': return strings.doc.resLabour;
        case 'machinery': return strings.doc.resMachinery;
        case 'materials': return strings.doc.resMaterials;
        case 'percent': return strings.doc.resPercent;
        default: return strings.doc.resOther;
      }
    };

    doc.setColumns(
      [
        { label: colLabel('code', strings.doc.colCode), widthMm: 24, align: 'left', hidden: !showCol('showCode') },
        { label: colLabel('unit', strings.doc.colUnit), widthMm: 12, align: 'left', hidden: !showCol('showUnit') },
        { label: colLabel('description', strings.doc.colDescription), widthMm: 82, align: 'left' },
        { label: colLabel('quantity', strings.doc.colQuantity), widthMm: 24, align: 'right', hidden: !showCol('showQuantity') },
        { label: colLabel('price', strings.doc.colPrice), widthMm: 22, align: 'right', hidden: !showCol('showPrice') },
        { label: colLabel('amount', strings.doc.colAmount), widthMm: 26, align: 'right', hidden: !showCol('showAmount') }
      ],
      {
        enabled: true,
        renderCells: (baseY, cols, label) => [
          textEl(cols[2].x + 0.8, baseY, label, 2.2, PALETTE.ink, { bold: true, italic: true }),
          cellRightText(cols[5], 0.8, baseY, fmt.money(roundTo(runningDirect, budget.decimals.amount)), 2.2, PALETTE.ink, { bold: true })
        ].filter(Boolean)
      }
    );
    doc.startFirstPage();
    const cols = doc.columns;
    let lastCategory: ResourceCategory | null = null;
    const qtyDec = Math.max(Math.abs(budget.decimals.quantity), Math.abs(budget.decimals.yield));

    for (let i = 0; i < resourcesSummary.resources.length && doc.canContinue; i++) {
      const res = resourcesSummary.resources[i];
      if (res.category !== lastCategory) {
        if (!doc.ensureSpace(10.0)) break;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.4, PALETTE.chapterBg, PALETTE.border, 0.16));
        doc.push(textEl(doc.pad + 1.2, doc.y + 3.7, categoryLabel(res.category), 2.4, PALETTE.ink, { bold: true }));
        doc.advance(5.4);
        lastCategory = res.category;
      }

      const descLines = wrapText(res.summary, cols[2].w - 1.6, 2.2);
      const rowH = Math.max(4.8, descLines.length * 3.1 + 1.6);
      if (!doc.ensureSpace(rowH)) break;

      if (i % 2 === 1) doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.zebraBg));
      doc.push(lineEl(doc.pad, doc.y + rowH, doc.widthMm - doc.pad, doc.y + rowH, PALETTE.gridLight, 0.14));
      const codeEl = codeCell(cols[0], 0.8, doc.y + 3.3, res.code, 2.1, accent, { bold: true });
      if (codeEl) doc.push(codeEl);
      const unitEl = cellText(cols[1], 0.6, doc.y + 3.3, res.unit, 2.1, PALETTE.inkMuted);
      if (unitEl) doc.push(unitEl);
      descLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.3 + li * 3.1, line, 2.2, PALETTE.ink));
      });
      if (!res.isPercent) {
        const qEl = cellRightText(cols[3], 0.8, doc.y + 3.3, fmt.num(res.totalQuantity, qtyDec), 2.15, PALETTE.ink);
        const pEl = cellRightText(cols[4], 0.8, doc.y + 3.3, fmt.money(res.unitPrice, budget.decimals.simplePrice), 2.15, PALETTE.ink);
        if (qEl) doc.push(qEl);
        if (pEl) doc.push(pEl);
      }
      const aEl = cellRightText(cols[5], 0.8, doc.y + 3.3, fmt.money(res.totalAmount), 2.15, PALETTE.ink, { bold: true });
      if (aEl) doc.push(aEl);
      runningDirect += res.totalAmount;
      doc.advance(rowH);
    }

    if (doc.canContinue && resourcesSummary.resources.length > 0) {
      doc.disableCarry();
      if (doc.ensureSpace(10.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.8, PALETTE.totalBg, accent, 0.2));
        doc.push(textEl(cols[2].x + 0.8, doc.y + 4.0, strings.doc.resourcesTotal, 2.4, PALETTE.ink, { bold: true }));
        const tEl = cellRightText(cols[5], 0.8, doc.y + 4.0, fmt.money(resourcesSummary.totalDirectCost), 2.4, PALETTE.ink, { bold: true });
        if (tEl) doc.push(tEl);
        doc.advance(6.8);
      }
    }

    if (doc.canContinue && resourcesSummary.itemsWithoutBreakdown > 0) {
      const note = strings.doc.itemsWithoutBreakdownNote.replace(
        '{count}',
        String(resourcesSummary.itemsWithoutBreakdown)
      );
      emitPaginatedLines(doc, wrapText(note, doc.contentW - 2, 2.1), doc.pad + 1, 2.1, 3.1, PALETTE.inkMuted, { italic: true });
    }

    const pages = doc.finish();
    return {
      pages,
      pageCount: pages.length,
      truncated: doc.truncated,
      itemCount: resourcesSummary.resources.length,
      totals,
      resourcesSummary
    };
  }

  // --- 8. COSTS & MARGINS ANALYSIS (A3) ------------------------------------
  if (options.kind === 'costs') {
    const margins = budgetMargins({ budget, amounts });
    if (!margins) {
      doc.setColumns([]);
      doc.startFirstPage();
      doc.push(textEl(doc.pad + 2, doc.y + 8, strings.noCosts, 2.8, PALETTE.inkMuted));
      doc.advance(12);
      const pages = doc.finish();
      return { pages, pageCount: pages.length, truncated: false, itemCount: 0, totals };
    }

    const { nodes, leafCount } = flattenChapters(selectedChapters);
    const selectedLeafSet = new Set(nodes.filter((n) => !n.item.chapter).map((n) => n.item.id));
    const missingInScope = margins.missing.filter((id) => selectedLeafSet.has(id));
    let runningCost = 0;
    let runningSale = 0;
    const amtDec = budget.decimals.amount;

    doc.setColumns(
      [
        { label: colLabel('code', strings.doc.colCode), widthMm: 18, align: 'left', hidden: !showCol('showCode') },
        { label: colLabel('unit', strings.doc.colUnit), widthMm: 9, align: 'left', hidden: !showCol('showUnit') },
        { label: colLabel('description', strings.doc.colDescription), widthMm: 47, align: 'left' },
        { label: colLabel('quantity', strings.doc.colQuantity), widthMm: 16, align: 'right', hidden: !showCol('showQuantity') },
        { label: strings.doc.colUnitCost, widthMm: 18, align: 'right' },
        { label: strings.doc.colK, widthMm: 11, align: 'right' },
        { label: colLabel('price', strings.doc.colPrice), widthMm: 18, align: 'right', hidden: !showCol('showPrice') },
        { label: strings.doc.colCostAmt, widthMm: 19, align: 'right' },
        { label: strings.doc.colSaleAmt, widthMm: 19, align: 'right' },
        { label: strings.doc.colMargin, widthMm: 19, align: 'right' },
        { label: strings.doc.colMarginPct, widthMm: 13, align: 'right', hidden: !showCol('showShare') }
      ],
      {
        enabled: true,
        renderCells: (baseY, cols, label) => [
          textEl(cols[2].x + 0.6, baseY, label, 2.0, PALETTE.ink, { bold: true, italic: true }),
          rightTextEl(cols[7].x + cols[7].w - 0.5, baseY, fmt.money(roundTo(runningCost, amtDec)), 1.95, PALETTE.ink, { bold: true }),
          rightTextEl(cols[8].x + cols[8].w - 0.5, baseY, fmt.money(roundTo(runningSale, amtDec)), 1.95, PALETTE.ink, { bold: true }),
          rightTextEl(cols[9].x + cols[9].w - 0.5, baseY, fmt.money(roundTo(runningSale - runningCost, amtDec)), 1.95, PALETTE.ink, { bold: true })
        ]
      }
    );
    doc.startFirstPage();
    const cols = doc.columns;

    if (missingInScope.length > 0 && doc.canContinue) {
      const warn = strings.doc.costsMissingWarn.replace('{count}', String(missingInScope.length));
      emitPaginatedLines(doc, wrapText(warn, doc.contentW - 2, 2.15, true), doc.pad + 1, 2.15, 3.2, PALETTE.warnInk, {
        bold: true,
        bottomGap: 1.5
      });
    }

    for (let ni = 0; ni < nodes.length && doc.canContinue; ni++) {
      const { item, depth } = nodes[ni];
      const fig = margins.items.get(item.id) ?? { cost: 0, sale: 0, missing: 0 };

      if (item.chapter) {
        const chTitle = titleOf(budget, item.concept) || item.code;
        const chMgn = marginOf(fig, budget);
        const chK = kOf(fig.sale, fig.cost);
        const rowH = 5.4;
        if (!doc.ensureSpace(rowH + 5.0)) break;
        const bg = depth === 0 ? PALETTE.chapterBg : PALETTE.subChapterBg;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, bg, PALETTE.border, 0.16));
        doc.push(textEl(doc.pad + 0.8 + Math.min(depth * 2.5, 8), doc.y + 3.7, truncateText(`${item.code}  ${chTitle}`, cols[0].w + cols[1].w + cols[2].w - 2, 2.15, true), 2.15, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cols[5].x + cols[5].w - 0.5, doc.y + 3.7, chK !== null ? fmt.plain(roundTo(chK, 3)) : '—', 1.95, PALETTE.inkMuted));
        doc.push(rightTextEl(cols[7].x + cols[7].w - 0.5, doc.y + 3.7, fmt.money(fig.cost), 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cols[8].x + cols[8].w - 0.5, doc.y + 3.7, fmt.money(fig.sale), 2.0, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cols[9].x + cols[9].w - 0.5, doc.y + 3.7, fmt.money(chMgn), 2.0, chMgn < 0 ? PALETTE.warnInk : PALETTE.ink, { bold: true }));
        const pctEl = cellRightText(cols[10], 0.5, doc.y + 3.7, fig.sale !== 0 ? fmt.pct(chMgn / fig.sale) : '—', 1.95, PALETTE.inkMuted);
        if (pctEl) doc.push(pctEl);
        doc.advance(rowH);
        continue;
      }

      const concept = conceptOf(budget, item.concept);
      const summary = titleOf(budget, item.concept) || item.code;
      const isPercent = amounts.percentItems.has(item.id);
      const salePrice = amounts.items.get(item.id)?.price ?? 0;
      const unitCost = isPercent ? undefined : costOf(budget, item);
      const hasCost = fig.missing === 0 && (unitCost !== undefined || isPercent || item.quantity === 0);
      const itemMgn = marginOf(fig, budget);
      const itemK = kOf(fig.sale, fig.cost);

      const descLines = wrapText(summary, cols[2].w - 1.2, 2.0);
      const rowH = Math.max(4.6, descLines.length * 2.85 + 1.5);
      if (!doc.ensureSpace(rowH)) break;

      if (ni % 2 === 1) doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.zebraBg));
      doc.push(lineEl(doc.pad, doc.y + rowH, doc.widthMm - doc.pad, doc.y + rowH, PALETTE.gridLight, 0.14));

      const baseY = doc.y + 3.2;
      const codeEl = codeCell(cols[0], 0.5, baseY, item.code, 1.95, accent, { bold: true });
      if (codeEl) doc.push(codeEl);
      const unitEl = cellText(cols[1], 0.4, baseY, concept?.unit ?? '', 1.95, PALETTE.inkMuted);
      if (unitEl) doc.push(unitEl);
      descLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.6, baseY + li * 2.85, line, 2.0, PALETTE.ink));
      });
      const qEl = cellRightText(cols[3], 0.5, baseY, isPercent ? fmt.rate(item.quantity) : fmt.num(item.quantity), 1.9, PALETTE.inkMuted);
      if (qEl) doc.push(qEl);
      doc.push(
        rightTextEl(
          cols[4].x + cols[4].w - 0.5,
          baseY,
          unitCost !== undefined ? fmt.price(unitCost) : hasCost ? '—' : strings.doc.costsWithoutCost,
          1.9,
          hasCost ? PALETTE.ink : PALETTE.warnInk,
          { italic: !hasCost }
        )
      );
      doc.push(rightTextEl(cols[5].x + cols[5].w - 0.5, baseY, itemK !== null ? fmt.plain(roundTo(itemK, 3)) : '—', 1.9, PALETTE.inkMuted));
      const pEl = cellRightText(cols[6], 0.5, baseY, isPercent ? fmt.rate(item.quantity) : fmt.price(salePrice), 1.9, PALETTE.ink);
      if (pEl) doc.push(pEl);
      doc.push(rightTextEl(cols[7].x + cols[7].w - 0.5, baseY, hasCost ? fmt.money(fig.cost) : '—', 1.9, PALETTE.ink));
      doc.push(rightTextEl(cols[8].x + cols[8].w - 0.5, baseY, hasCost ? fmt.money(fig.sale) : '—', 1.9, PALETTE.ink));
      doc.push(rightTextEl(cols[9].x + cols[9].w - 0.5, baseY, hasCost ? fmt.money(itemMgn) : '—', 1.9, itemMgn < 0 ? PALETTE.warnInk : PALETTE.ink, { bold: hasCost }));
      const pctEl = cellRightText(cols[10], 0.5, baseY, hasCost && fig.sale !== 0 ? fmt.pct(itemMgn / fig.sale) : '—', 1.9, PALETTE.inkMuted);
      if (pctEl) doc.push(pctEl);

      runningCost += fig.cost;
      runningSale += fig.sale;
      doc.advance(rowH);
    }

    if (doc.canContinue && leafCount > 0) {
      doc.disableCarry();
      const isFull = selectedChapters.length === budget.root.children.length;
      const rootFig = margins.items.get(budget.root.id) ?? { cost: 0, sale: 0, missing: 0 };
      const totCost = isFull ? rootFig.cost : roundTo(runningCost, amtDec);
      const totSale = isFull ? rootFig.sale : roundTo(runningSale, amtDec);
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

      const sumRows: Array<{ label: string; value: string; bold?: boolean; hi?: boolean }> = [
        { label: strings.doc.costsTotalCost, value: fmt.money(totCost), bold: true },
        { label: strings.doc.costsTotalSale, value: fmt.money(totSale), bold: true },
        {
          label: `${strings.doc.costsDirectMargin}${totK !== null ? ` (K = ${fmt.plain(roundTo(totK, 3))})` : ''}`,
          value: `${fmt.money(directMgn)}${totSale !== 0 ? ` (${fmt.pct(directMgn / totSale)})` : ''}`,
          bold: true
        },
        { label: strings.doc.costsContractSale, value: fmt.money(contractSale) },
        {
          label: strings.doc.costsContractMargin,
          value: `${fmt.money(contractMgn)}${contractSale !== 0 ? ` (${fmt.pct(contractMgn / contractSale)})` : ''}`,
          bold: true,
          hi: true
        }
      ];
      const rH = 5.4;
      if (doc.ensureSpace((sumRows.length + 1) * rH + 8)) {
        doc.advance(2.5);
        const boxW = Math.min(doc.contentW, 145);
        const boxX = doc.widthMm - doc.pad - boxW;
        doc.push(boxPoly(boxX, doc.y, boxW, rH, accent));
        doc.push(textEl(boxX + 1.5, doc.y + 3.7, strings.doc.costsSummaryTitle, 2.2, inkOver(accent), { bold: true }));
        doc.advance(rH);
        for (const sr of sumRows) {
          const bg = sr.hi ? PALETTE.totalBg : sr.bold ? PALETTE.subChapterBg : PALETTE.bg;
          doc.push(boxPoly(boxX, doc.y, boxW, rH, bg, PALETTE.grid, 0.16));
          doc.push(textEl(boxX + 1.5, doc.y + 3.7, truncateText(sr.label, boxW - 46, 2.2, sr.bold), 2.2, PALETTE.ink, { bold: sr.bold }));
          doc.push(rightTextEl(boxX + boxW - 1.5, doc.y + 3.7, sr.value, 2.2, PALETTE.ink, { bold: sr.bold }));
          doc.advance(rH);
        }
      }
      if (missingInScope.length > 0 && doc.canContinue) {
        const warn = strings.doc.costsMissingWarn.replace('{count}', String(missingInScope.length));
        doc.advance(1.5);
        emitPaginatedLines(doc, wrapText(warn, doc.contentW - 2, 2.1, true), doc.pad + 1, 2.1, 3.1, PALETTE.warnInk, { bold: true });
      }
    }

    const pages = doc.finish();
    return {
      pages,
      pageCount: pages.length,
      truncated: doc.truncated,
      itemCount: leafCount,
      totals,
      marginsSummary: margins
    };
  }

  // --- 9. CERTIFICATION (PREVIOUS, PERIOD, TO DATE + CERTIFIED LINES A4) ---
  const cert = options.certification;
  if (!cert) {
    doc.setColumns([]);
    doc.startFirstPage();
    doc.push(textEl(doc.pad + 2, doc.y + 8, strings.noCertification, 2.8, PALETTE.inkMuted));
    doc.advance(12);
    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: false, itemCount: 0, totals };
  }

  const certSummary = evaluateCertification(budget, amounts, cert, options.previousCertification);
  const selectedIds = new Set(selectedChapters.map((c) => c.id));
  const isFullSelection = selectedChapters.length === budget.root.children.length;
  const filteredRows: CertificationItemRow[] = isFullSelection
    ? certSummary.rows
    : certSummary.rows.filter((r) => {
        return selectedIds.has(chapterOf(r));
      });

  let runPrev = 0;
  let runPeriod = 0;
  let runCum = 0;
  const amtDec = budget.decimals.amount;

  doc.setColumns(
    [
      { label: colLabel('code', strings.doc.colCode), widthMm: 20, align: 'left', hidden: !showCol('showCode') },
      { label: colLabel('unit', strings.doc.colUnit), widthMm: 10, align: 'left', hidden: !showCol('showUnit') },
      { label: colLabel('description', strings.doc.colDescription), widthMm: 52, align: 'left' },
      { label: strings.doc.colPrevQty, widthMm: 16, align: 'right' },
      { label: strings.doc.colPrevAmt, widthMm: 22, align: 'right' },
      { label: strings.doc.colPeriodQty, widthMm: 16, align: 'right' },
      { label: strings.doc.colPeriodAmt, widthMm: 22, align: 'right' },
      { label: strings.doc.colCumQty, widthMm: 16, align: 'right' },
      { label: strings.doc.colCumAmt, widthMm: 22, align: 'right' },
      { label: strings.doc.colPct, widthMm: 14, align: 'right', hidden: !showCol('showShare') }
    ],
    {
      enabled: true,
      renderCells: (baseY, cols, label) => [
        textEl(cols[2].x + 0.6, baseY, label, 2.05, PALETTE.ink, { bold: true, italic: true }),
        rightTextEl(cols[4].x + cols[4].w - 0.6, baseY, fmt.money(roundTo(runPrev, amtDec)), 2.0, PALETTE.ink, { bold: true }),
        rightTextEl(cols[6].x + cols[6].w - 0.6, baseY, fmt.money(roundTo(runPeriod, amtDec)), 2.0, PALETTE.ink, { bold: true }),
        rightTextEl(cols[8].x + cols[8].w - 0.6, baseY, fmt.money(roundTo(runCum, amtDec)), 2.0, PALETTE.ink, { bold: true })
      ]
    }
  );
  doc.startFirstPage();
  const cols = doc.columns;

  let currentChapter = '';
  for (let i = 0; i < filteredRows.length && doc.canContinue; i++) {
    const row = filteredRows[i];
    // By its place: two chapters may have the same code.
    const chapter = row.gone ? strings.doc.goneItems : row.itemId.slice(0, row.itemId.lastIndexOf('/') + 1);
    if (i === 0 || chapter !== currentChapter) {
      currentChapter = chapter;
      const chLabel = row.gone ? strings.doc.goneItems : `${row.chapterCode}  ${row.chapterName}`;
      if (!doc.ensureSpace(10.0)) break;
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.2, PALETTE.chapterBg, PALETTE.border, 0.16));
      doc.push(textEl(doc.pad + 1.0, doc.y + 3.6, truncateText(chLabel, doc.contentW - 2, 2.25, true), 2.25, PALETTE.ink, { bold: true }));
      doc.advance(5.2);
    }

    const descLines = wrapText(row.summary, cols[2].w - 1.2, 2.05);
    const rowH = Math.max(4.8, descLines.length * 2.9 + 1.6);
    if (!doc.ensureSpace(rowH)) break;

    if (i % 2 === 1) doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rowH, PALETTE.zebraBg));
    doc.push(lineEl(doc.pad, doc.y + rowH, doc.widthMm - doc.pad, doc.y + rowH, PALETTE.gridLight, 0.14));

    const baseY = doc.y + 3.3;
    const isPercent = amounts.percentItems.has(row.itemId);
    const codeEl = codeCell(cols[0], 0.6, baseY, row.code, 2.0, accent, { bold: true });
    if (codeEl) doc.push(codeEl);
    const unitEl = cellText(cols[1], 0.4, baseY, row.unit, 2.0, PALETTE.inkMuted);
    if (unitEl) doc.push(unitEl);
    descLines.forEach((line, li) => {
      doc.push(textEl(cols[2].x + 0.6, baseY + li * 2.9, line, 2.05, PALETTE.ink));
    });
    doc.push(rightTextEl(cols[3].x + cols[3].w - 0.5, baseY, isPercent ? fmt.rate(row.previousQuantity) : fmt.num(row.previousQuantity), 1.95, PALETTE.inkMuted));
    doc.push(rightTextEl(cols[4].x + cols[4].w - 0.5, baseY, fmt.money(row.previousAmount), 1.95, PALETTE.ink));
    doc.push(rightTextEl(cols[5].x + cols[5].w - 0.5, baseY, isPercent ? fmt.rate(row.periodQuantity) : fmt.num(row.periodQuantity), 1.95, PALETTE.inkMuted));
    doc.push(rightTextEl(cols[6].x + cols[6].w - 0.5, baseY, fmt.money(row.periodAmount), 1.95, PALETTE.ink, { bold: row.periodAmount !== 0 }));
    doc.push(rightTextEl(cols[7].x + cols[7].w - 0.5, baseY, isPercent ? fmt.rate(row.cumulativeQuantity) : fmt.num(row.cumulativeQuantity), 1.95, PALETTE.inkMuted));
    doc.push(rightTextEl(cols[8].x + cols[8].w - 0.5, baseY, fmt.money(row.cumulativeAmount), 1.95, PALETTE.ink, { bold: true }));
    const pctEl = cellRightText(cols[9], 0.5, baseY, fmt.pct(row.fraction), 1.95, row.fraction > 1 + 1e-9 ? PALETTE.warnInk : PALETTE.inkMuted);
    if (pctEl) doc.push(pctEl);

    runPrev += row.previousAmount;
    runPeriod += row.periodAmount;
    runCum += row.cumulativeAmount;
    doc.advance(rowH);

    // Line-level certification breakdown (A4) when this item has certified lines
    if (
      includeMeasurementLines &&
      !row.gone &&
      doc.canContinue &&
      ((cert.lines && Object.hasOwn(cert.lines, row.itemId)) ||
        (options.previousCertification?.lines && Object.hasOwn(options.previousCertification.lines, row.itemId)))
    ) {
      const item = findItem(budget.root, row.itemId);
      if (item) {
        const curDetail = linesOf(budget, item, cert);
        const prevDetail = linesOf(budget, item, options.previousCertification);
        const prevByAt = new Map<number, number>();
        const prevGone: Array<{ key: string; qty: number; used: boolean }> = [];
        const lineKey = (l: typeof curDetail.rows[number]['line']) =>
          JSON.stringify([l.comment, l.kind, l.dims, l.formula ?? '', l.guids]);
        for (const pr of prevDetail.rows) {
          if (pr.at !== null) prevByAt.set(pr.at, pr.quantity);
          else prevGone.push({ key: lineKey(pr.line), qty: pr.quantity, used: false });
        }

        const lineDec = budget.decimals.lineQuantity;
        const emitLineRow = (label: string, prevQ: number, cumQ: number, dec: number, gone: boolean) => {
          const perQ = roundTo(cumQ - prevQ, dec);
          if (prevQ === 0 && cumQ === 0) return;
          const lh = 3.9;
          if (!doc.ensureSpace(lh)) return;
          const tag = gone ? ` (${strings.doc.certLineGone})` : '';
          doc.push(
            textEl(
              cols[2].x + 2.0,
              doc.y + 2.8,
              truncateText(`${label}${tag}`, cols[2].w - 2.6, 1.85),
              1.85,
              gone ? PALETTE.warnInk : PALETTE.inkMuted,
              { italic: true }
            )
          );
          doc.push(rightTextEl(cols[3].x + cols[3].w - 0.5, doc.y + 2.8, fmt.num(prevQ, dec), 1.8, PALETTE.inkMuted));
          doc.push(rightTextEl(cols[5].x + cols[5].w - 0.5, doc.y + 2.8, fmt.num(perQ, dec), 1.8, PALETTE.inkMuted));
          doc.push(rightTextEl(cols[7].x + cols[7].w - 0.5, doc.y + 2.8, fmt.num(cumQ, dec), 1.8, PALETTE.inkMuted));
          doc.advance(lh);
        };

        for (const lr of curDetail.rows) {
          let prevQ = 0;
          if (lr.at !== null) {
            prevQ = prevByAt.get(lr.at) ?? 0;
          } else {
            const k = lineKey(lr.line);
            const hit = prevGone.find((pg) => !pg.used && pg.key === k);
            if (hit) {
              hit.used = true;
              prevQ = hit.qty;
            }
          }
          const dims = lr.line.dims.map((d) => (d === null ? '' : fmt.dim(d))).filter(Boolean).join(' x ');
          const label = lr.line.comment
            ? dims
              ? `${lr.line.comment} [${dims}]`
              : lr.line.comment
            : dims || strings.doc.colComment;
          emitLineRow(label, prevQ, lr.quantity, lineDec, lr.at === null);
        }
        for (const pg of prevGone) {
          if (pg.used || pg.qty === 0) continue;
          const match = prevDetail.rows.find((pr) => pr.at === null && lineKey(pr.line) === pg.key);
          const label = match?.line.comment || strings.doc.certLineGone;
          emitLineRow(label, pg.qty, 0, lineDec, true);
        }
        if (curDetail.rest !== 0 || prevDetail.rest !== 0) {
          emitLineRow(strings.doc.certLineRest, prevDetail.rest, curDetail.rest, budget.decimals.quantity, false);
        }
        if (item.factor !== undefined && doc.canContinue) {
          const fh = 3.6;
          if (doc.ensureSpace(fh)) {
            const fNote = strings.doc.certLineFactor.replace('{factor}', fmt.plain(item.factor));
            doc.push(textEl(cols[2].x + 2.0, doc.y + 2.6, truncateText(fNote, cols[2].w + cols[3].w - 2, 1.8), 1.8, PALETTE.accent, { italic: true }));
            doc.advance(fh);
          }
        }
      }
    }
  }

  // Certification totals summary table (Previous / Period / To date)
  if (doc.canContinue && filteredRows.length > 0) {
    doc.disableCarry();
    const prevPem = isFullSelection ? certSummary.previousPem : roundTo(runPrev, amtDec);
    const cumPem = isFullSelection ? certSummary.cumulativePem : roundTo(runCum, amtDec);
    const periodPem = isFullSelection ? certSummary.periodPem : roundTo(cumPem - prevPem, amtDec);

    const { previous: ratesThen, cumulative: ratesNow } = certSummary.rates;
    const ratesFor = (pem: number, rates: BudgetRates) => {
      const part = (amount: number, pct: number) => roundTo((amount * pct) / 100, amtDec);
      const ov = part(pem, rates.overhead);
      const pr = part(pem, rates.profit);
      const pec = roundTo(pem + ov + pr, amtDec);
      const disc = part(pec, rates.discount);
      const net = roundTo(pec - disc, amtDec);
      const vat = part(net, rates.vat);
      return { pem, ov, pr, pec, disc, net, vat, total: roundTo(net + vat, amtDec) };
    };
    const rPrev = ratesFor(prevPem, ratesThen);
    const rCum = ratesFor(cumPem, ratesNow);
    /** Each certification has its own rates once it is closed: when they differ, both are said. */
    const applied = (key: keyof BudgetRates) => ratesThen[key] !== 0 || ratesNow[key] !== 0;
    const said = (key: keyof BudgetRates) => [...new Set([ratesThen[key], ratesNow[key]])].map((rate) => fmt.plain(rate)).join(' / ');
    const rPer = {
      pem: periodPem,
      ov: roundTo(rCum.ov - rPrev.ov, amtDec),
      pr: roundTo(rCum.pr - rPrev.pr, amtDec),
      pec: isFullSelection ? certSummary.periodPec : roundTo(rCum.pec - rPrev.pec, amtDec),
      disc: roundTo(rCum.disc - rPrev.disc, amtDec),
      net: roundTo(rCum.net - rPrev.net, amtDec),
      vat: roundTo(rCum.vat - rPrev.vat, amtDec),
      total: isFullSelection ? certSummary.periodTotal : roundTo(rCum.total - rPrev.total, amtDec)
    };

    const sumRows: Array<{ label: string; prev: number; per: number; cum: number; bold?: boolean; hi?: boolean }> = [
      { label: strings.doc.pem, prev: rPrev.pem, per: rPer.pem, cum: rCum.pem, bold: true }
    ];
    if (applied('overhead')) {
      sumRows.push({ label: strings.doc.overhead.replace('{rate}', said('overhead')), prev: rPrev.ov, per: rPer.ov, cum: rCum.ov });
    }
    if (applied('profit')) {
      sumRows.push({ label: strings.doc.profit.replace('{rate}', said('profit')), prev: rPrev.pr, per: rPer.pr, cum: rCum.pr });
    }
    if (rCum.pec !== rCum.pem || rPrev.pec !== rPrev.pem) {
      sumRows.push({ label: strings.doc.pec, prev: rPrev.pec, per: rPer.pec, cum: rCum.pec, bold: true });
    }
    if (applied('discount')) {
      sumRows.push({ label: strings.doc.discount.replace('{rate}', said('discount')), prev: -rPrev.disc, per: -rPer.disc, cum: -rCum.disc });
      sumRows.push({ label: strings.doc.netAfterDiscount, prev: rPrev.net, per: rPer.net, cum: rCum.net, bold: true });
    }
    if (applied('vat')) {
      sumRows.push({ label: strings.doc.vat.replace('{rate}', said('vat')), prev: rPrev.vat, per: rPer.vat, cum: rCum.vat });
    }
    sumRows.push({ label: strings.doc.grandTotal, prev: rPrev.total, per: rPer.total, cum: rCum.total, bold: true, hi: true });

    const rH = 5.2;
    if (doc.ensureSpace((sumRows.length + 1) * rH + 10)) {
      doc.advance(2.5);
      // Mini header row
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rH, accent));
      doc.push(textEl(doc.pad + 1.2, doc.y + 3.6, strings.doc.certSummaryTitle, 2.2, PALETTE.headerInk, { bold: true }));
      const colW = 28;
      const xCum = doc.widthMm - doc.pad - 1.0;
      const xPer = xCum - colW;
      const xPrev = xPer - colW;
      doc.push(rightTextEl(xPrev, doc.y + 3.6, strings.doc.colPrevAmt, 2.2, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xPer, doc.y + 3.6, strings.doc.colPeriodAmt, 2.2, PALETTE.headerInk, { bold: true }));
      doc.push(rightTextEl(xCum, doc.y + 3.6, strings.doc.colCumAmt, 2.2, PALETTE.headerInk, { bold: true }));
      doc.advance(rH);

      for (const sr of sumRows) {
        const bg = sr.hi ? PALETTE.totalBg : sr.bold ? PALETTE.subChapterBg : PALETTE.bg;
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rH, bg, PALETTE.grid, 0.15));
        doc.push(textEl(doc.pad + 1.2, doc.y + 3.6, sr.label, 2.2, PALETTE.ink, { bold: sr.bold }));
        doc.push(rightTextEl(xPrev, doc.y + 3.6, fmt.money(sr.prev), 2.2, PALETTE.ink, { bold: sr.bold }));
        doc.push(rightTextEl(xPer, doc.y + 3.6, fmt.money(sr.per), 2.2, PALETTE.ink, { bold: sr.bold }));
        doc.push(rightTextEl(xCum, doc.y + 3.6, fmt.money(sr.cum), 2.2, PALETTE.ink, { bold: sr.bold }));
        doc.advance(rH);
      }

      // Period total in words
      const periodWords = amountInWords(rPer.total, {
        currency: budget.currency,
        decimals: amtDec,
        locale: options.locale
      });
      const sentence = strings.doc.certTotalInWords.replace('{words}', periodWords.toUpperCase());
      doc.advance(2.0);
      emitPaginatedLines(doc, wrapText(sentence, doc.contentW - 2, 2.2, true), doc.pad + 1, 2.2, 3.3, PALETTE.ink, { bold: true });
    }
  }

  const pages = doc.finish();
  return {
    pages,
    pageCount: pages.length,
    truncated: doc.truncated,
    itemCount: filteredRows.length,
    totals,
    certificationSummary: certSummary
  };
}
