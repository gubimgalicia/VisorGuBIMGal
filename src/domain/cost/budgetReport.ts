import { en, es, gl, type I18nCatalogue } from '../../shared/i18n';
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
import { lineValue, roundTo } from './measurement';
import { titleOf } from './budgetRows';
import { conceptOf, type Budget, type BudgetItem, type BudgetRates, type Concept } from './types';

export type BudgetReportKind =
  | 'measurements'
  | 'budget'
  | 'summary'
  | 'priceTable1'
  | 'priceTable2'
  | 'priceJustification'
  | 'resources'
  | 'certification';

export const BUDGET_REPORT_KINDS: readonly BudgetReportKind[] = [
  'measurements',
  'budget',
  'summary',
  'priceTable1',
  'priceTable2',
  'priceJustification',
  'resources',
  'certification'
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
  /** Include individual measurement lines in `budget` report. Default true. */
  includeMeasurementLines?: boolean;
  /** Required for `kind === 'certification'`. */
  certification?: Certification | null;
  /** Optional previous certification for period deltas. */
  previousCertification?: Certification | null;
  /** Optional cap on generated pages (used for instant preview on huge budgets). */
  maxPages?: number;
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
    this.plainFmt = new Intl.NumberFormat(this.localeTag, { maximumFractionDigits: 4, useGrouping: true });
    this.pctFmt = new Intl.NumberFormat(this.localeTag, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  money(value: number, decimals = this.amtDec): string {
    const d = Math.max(0, Math.min(6, Math.abs(decimals)));
    let nf = this.moneyFmts.get(d);
    if (!nf) {
      const hasIso = /^[A-Z]{3}$/.test(this.currency);
      nf = new Intl.NumberFormat(
        this.localeTag,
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
      nf = new Intl.NumberFormat(this.localeTag, {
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
  readonly headerH = 14.5;
  readonly colHeaderH = 6.2;
  readonly carryRowH = 5.4;
  readonly bodyTop: number;
  readonly bodyBottom: number;

  private readonly reportTitle: string;
  private readonly projectTitle: string;
  private readonly authorText: string;
  private readonly dateText: string;
  private readonly strings: ReportStrings;
  private readonly maxPages: number;
  private cols: Array<{ label: string; x: number; w: number; align: 'left' | 'right' }> = [];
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
    maxPages?: number
  ) {
    const dim = PRINTABLE_MM[paper][orientation];
    this.widthMm = dim.widthMm;
    this.heightMm = dim.heightMm;
    this.contentW = this.widthMm - 2 * this.pad;
    this.bodyTop = this.headerH + this.colHeaderH;
    this.bodyBottom = this.heightMm - this.pad;
    this.reportTitle = reportTitle;
    this.projectTitle = (header?.project ?? '').trim();
    this.authorText = (header?.author ?? '').trim();
    this.dateText = (header?.date ?? '').trim();
    this.strings = strings;
    this.maxPages = maxPages && maxPages > 0 ? maxPages : Number.POSITIVE_INFINITY;
  }

  setColumns(defs: readonly ColumnDef[], carry?: CarryState | null): void {
    const totalRequested = defs.reduce((s, c) => s + c.widthMm, 0);
    const scale = totalRequested > 0 ? this.contentW / totalRequested : 1;
    let x = this.pad;
    this.cols = defs.map((d) => {
      const w = d.widthMm * scale;
      const col = { label: d.label, x, w, align: d.align };
      x += w;
      return col;
    });
    this.carry = carry ?? null;
  }

  get columns(): readonly { label: string; x: number; w: number; align: 'left' | 'right' }[] {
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
      this.flushCurrentPage();
    }
    if (this.pages.length === 0) {
      this.openPage(false);
      this.push(textEl(this.pad + 2, this.cursorY + 6, this.strings.doc.emptyContent, 2.8, PALETTE.inkMuted));
      this.flushCurrentPage();
    }
    const totalLabel = this.truncated ? `${this.pages.length}+` : String(this.pages.length);
    return this.pages.map((svg) => svg.replaceAll(PAGE_TOTAL_TOKEN, totalLabel));
  }

  private openPage(withBroughtForward: boolean): void {
    const pageNum = this.pages.length + 1;
    const el: string[] = [];
    el.push(boxPoly(0, 0, this.widthMm, this.heightMm, PALETTE.bg));

    // Running page header
    const leftTitle = this.projectTitle || this.reportTitle;
    const maxTitleW = this.contentW * 0.65;
    el.push(textEl(this.pad, 4.6, truncateText(leftTitle, maxTitleW, 3.6, true), 3.6, PALETTE.ink, { bold: true }));
    el.push(textEl(this.pad, 9.2, truncateText(this.reportTitle, maxTitleW, 2.7), 2.7, PALETTE.accent, { bold: true }));

    const pageLabel = this.strings.doc.pageOf
      .replace('{page}', String(pageNum))
      .replace('{total}', PAGE_TOTAL_TOKEN);
    el.push(rightTextEl(this.widthMm - this.pad, 4.6, pageLabel, 2.6, PALETTE.ink, { bold: true }));

    const metaParts: string[] = [];
    if (this.authorText) metaParts.push(this.strings.doc.authorPrefix.replace('{author}', this.authorText));
    if (this.dateText) metaParts.push(this.strings.doc.datePrefix.replace('{date}', this.dateText));
    if (metaParts.length > 0) {
      el.push(
        rightTextEl(
          this.widthMm - this.pad,
          9.2,
          truncateText(metaParts.join('  |  '), this.contentW * 0.55, 2.2),
          2.2,
          PALETTE.inkMuted
        )
      );
    }

    el.push(lineEl(this.pad, 11.8, this.widthMm - this.pad, 11.8, PALETTE.accent, 0.35));

    // Repeated table column header bar
    if (this.cols.length > 0) {
      const top = this.headerH;
      el.push(boxPoly(this.pad, top, this.contentW, this.colHeaderH, PALETTE.headerBg));
      const baseY = top + this.colHeaderH - 2.0;
      for (const col of this.cols) {
        const label = truncateText(col.label, col.w - 1.6, 2.3, true);
        if (col.align === 'right') {
          el.push(rightTextEl(col.x + col.w - 0.8, baseY, label, 2.3, PALETTE.headerInk, { bold: true }));
        } else {
          el.push(textEl(col.x + 0.8, baseY, label, 2.3, PALETTE.headerInk, { bold: true }));
        }
      }
      this.cursorY = top + this.colHeaderH;
    } else {
      this.cursorY = 13.0;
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
  const includeLongText = options.includeLongText !== false;
  const includeMeasurementLines = options.includeMeasurementLines !== false;

  const projectTitle =
    (options.header?.project ?? '').trim() ||
    budget.header.title ||
    titleOf(budget, budget.root.concept) ||
    budget.root.code;
  const reportTitle =
    options.kind === 'certification' && options.certification
      ? strings.doc.certHeader
          .replace('{number}', String(options.certification.number))
          .replace('{date}', options.certification.date)
      : reportKindTitle(options.kind, strings);

  const doc = new ReportPaginator(
    options.paper,
    options.orientation,
    reportTitle,
    { ...options.header, project: projectTitle },
    strings,
    options.maxPages
  );

  // --- 1. SUMMARY BY CHAPTERS ----------------------------------------------
  if (options.kind === 'summary') {
    let runningPem = 0;
    doc.setColumns(
      [
        { label: strings.doc.colCode, widthMm: 26, align: 'left' },
        { label: strings.doc.colDescription, widthMm: 108, align: 'left' },
        { label: strings.doc.colAmount, widthMm: 34, align: 'right' },
        { label: strings.doc.colShare, widthMm: 22, align: 'right' }
      ],
      {
        enabled: true,
        renderCells: (baseY, cols, label) => [
          textEl(cols[1].x + 0.8, baseY, label, 2.3, PALETTE.ink, { bold: true, italic: true }),
          rightTextEl(cols[2].x + cols[2].w - 0.8, baseY, fmt.money(roundTo(runningPem, budget.decimals.amount)), 2.3, PALETTE.ink, { bold: true })
        ]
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
      doc.push(textEl(cols[0].x + 0.8, doc.y + 3.8, truncateText(ch.code, cols[0].w - 1.4, 2.4, true), 2.4, PALETTE.ink, { bold: true }));
      descLines.forEach((line, li) => {
        doc.push(textEl(cols[1].x + 0.8, doc.y + 3.8 + li * 3.4, line, 2.4, PALETTE.ink));
      });
      doc.push(rightTextEl(cols[2].x + cols[2].w - 0.8, doc.y + 3.8, fmt.money(chAmt), 2.4, PALETTE.ink));
      const share = totals.pem !== 0 ? fmt.pct(chAmt / totals.pem) : '';
      doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.8, share, 2.3, PALETTE.inkMuted));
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
          { label: strings.doc.colCode, widthMm: 22, align: 'left' },
          { label: strings.doc.colUnit, widthMm: 12, align: 'left' },
          { label: strings.doc.colDescription, widthMm: 86, align: 'left' },
          { label: strings.doc.colQuantity, widthMm: 22, align: 'right' },
          { label: strings.doc.colPrice, widthMm: 22, align: 'right' },
          { label: strings.doc.colAmount, widthMm: 26, align: 'right' }
        ],
        {
          enabled: true,
          renderCells: (baseY, cols, label) => [
            textEl(cols[2].x + 0.8, baseY, label, 2.2, PALETTE.ink, { bold: true, italic: true }),
            rightTextEl(cols[5].x + cols[5].w - 0.8, baseY, fmt.money(roundTo(runningAmt, budget.decimals.amount)), 2.2, PALETTE.ink, { bold: true })
          ]
        }
      );
    } else {
      doc.setColumns([
        { label: strings.doc.colCode, widthMm: 24, align: 'left' },
        { label: strings.doc.colUnit, widthMm: 12, align: 'left' },
        { label: strings.doc.colDescription, widthMm: 78, align: 'left' },
        { label: strings.doc.colUnits, widthMm: 14, align: 'right' },
        { label: strings.doc.colLength, widthMm: 14, align: 'right' },
        { label: strings.doc.colWidth, widthMm: 14, align: 'right' },
        { label: strings.doc.colHeight, widthMm: 14, align: 'right' },
        { label: strings.doc.colPartial, widthMm: 20, align: 'right' }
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
        doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + rowH - 1.6, fmt.money(chAmt), 2.2, PALETTE.ink, { bold: true }));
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
      doc.push(textEl(cols[0].x + 0.8, doc.y + 3.5, truncateText(item.code, cols[0].w - 1.2, 2.2, true), 2.2, PALETTE.accent, { bold: true }));
      doc.push(textEl(cols[1].x + 0.6, doc.y + 3.5, truncateText(unit, cols[1].w - 1.0, 2.2), 2.2, PALETTE.inkMuted));
      summaryLines.forEach((line, li) => {
        doc.push(textEl(descCol.x + 0.8, doc.y + 3.5 + li * 3.2, line, 2.3, PALETTE.ink, { bold: true }));
      });

      if (isBudget) {
        const qtyLabel = isPercent ? fmt.rate(item.quantity) : fmt.num(item.quantity);
        doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.5, qtyLabel, 2.2, PALETTE.ink));
        doc.push(rightTextEl(cols[4].x + cols[4].w - 0.8, doc.y + 3.5, fmt.price(itemAmt.price), 2.2, PALETTE.ink));
        doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + 3.5, fmt.money(itemAmt.amount), 2.2, PALETTE.ink, { bold: true }));
        runningAmt += itemAmt.amount;
      } else if (item.lines.length === 0) {
        // Measurements report with total-only item
        doc.push(rightTextEl(cols[7].x + cols[7].w - 0.8, doc.y + 3.5, fmt.num(item.quantity), 2.2, PALETTE.ink, { bold: true }));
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
              doc.push(rightTextEl(cols[3].x + cols[3].w - 0.6, doc.y + 3.0, fmt.dim(ml.dims[0]), 2.0, PALETTE.inkMuted));
              doc.push(rightTextEl(cols[4].x + cols[4].w - 0.6, doc.y + 3.0, fmt.dim(ml.dims[1]), 2.0, PALETTE.inkMuted));
              doc.push(rightTextEl(cols[5].x + cols[5].w - 0.6, doc.y + 3.0, fmt.dim(ml.dims[2]), 2.0, PALETTE.inkMuted));
              doc.push(rightTextEl(cols[6].x + cols[6].w - 0.6, doc.y + 3.0, fmt.dim(ml.dims[3]), 2.0, PALETTE.inkMuted));
            }
            doc.push(rightTextEl(cols[7].x + cols[7].w - 0.8, doc.y + 3.0, fmt.num(displayVal, budget.decimals.lineQuantity), 2.0, isSub ? PALETTE.ink : PALETTE.inkMuted, { bold: isSub }));
          } else {
            const dimsText = isSub
              ? ''
              : ml.dims.map((d) => (d === null ? '' : fmt.dim(d))).filter(Boolean).join(' x ');
            const fullComment = dimsText ? `${label ? `${label}  ` : ''}[${dimsText}]` : label;
            doc.push(textEl(cols[2].x + 1.6, doc.y + 3.0, truncateText(fullComment, cols[2].w - 2.2, 1.95, isSub), 1.95, PALETTE.inkMuted, { italic: isSub }));
            doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.0, fmt.num(displayVal, budget.decimals.lineQuantity), 1.95, PALETTE.inkMuted, { bold: isSub }));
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
              doc.push(rightTextEl(cols[7].x + cols[7].w - 0.8, doc.y + 3.0, fmt.num(item.quantity), 2.1, PALETTE.ink, { bold: true }));
            }
            doc.advance(fRowH);
          }
        } else if (!isBudget && doc.canContinue) {
          const totRowH = 4.4;
          if (doc.ensureSpace(totRowH)) {
            doc.push(lineEl(cols[6].x, doc.y + 0.3, cols[7].x + cols[7].w, doc.y + 0.3, PALETTE.border, 0.16));
            doc.push(rightTextEl(cols[6].x + cols[6].w - 0.8, doc.y + 3.2, strings.doc.itemTotal, 2.0, PALETTE.ink, { bold: true }));
            doc.push(rightTextEl(cols[7].x + cols[7].w - 0.8, doc.y + 3.2, fmt.num(item.quantity), 2.1, PALETTE.ink, { bold: true }));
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
      { label: strings.doc.colCode, widthMm: 26, align: 'left' },
      { label: strings.doc.colUnit, widthMm: 14, align: 'left' },
      { label: strings.doc.colDescription, widthMm: 120, align: 'left' },
      { label: strings.doc.colPrice, widthMm: 30, align: 'right' }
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
      doc.push(textEl(cols[0].x + 0.8, doc.y + 3.6, truncateText(item.code, cols[0].w - 1.2, 2.25, true), 2.25, PALETTE.accent, { bold: true }));
      doc.push(textEl(cols[1].x + 0.6, doc.y + 3.6, truncateText(unit, cols[1].w - 1.0, 2.25), 2.25, PALETTE.inkMuted));
      summaryLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.6 + li * 3.3, line, 2.35, PALETTE.ink, { bold: true }));
      });
      const priceLabel = isPercent ? fmt.rate(item.quantity) : fmt.price(price);
      doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.6, priceLabel, 2.35, PALETTE.ink, { bold: true }));
      doc.advance(headH);

      if (includeLongText && concept?.text) {
        const trimmedLong = concept.text.trim();
        if (trimmedLong && trimmedLong !== summary.trim()) {
          const longLines = wrapText(trimmedLong, cols[2].w - 1.6, 2.05);
          emitPaginatedLines(doc, longLines, cols[2].x + 0.8, 2.05, 2.9, PALETTE.inkMuted, { bottomGap: 0.6 });
        }
      }

      emitPaginatedLines(doc, wordsLines, cols[2].x + 0.8, 2.15, 3.2, PALETTE.accent, { bold: true, bottomGap: 1.4 });
    }

    const pages = doc.finish();
    return { pages, pageCount: pages.length, truncated: doc.truncated, itemCount: leafCount, totals };
  }

  // --- 5. CUADRO DE PRECIOS Nº 2 (BREAKDOWN BY CATEGORY) -------------------
  if (options.kind === 'priceTable2') {
    const { nodes, leafCount } = flattenChapters(selectedChapters);
    const bdCache = new Map<string, { lines: BreakdownAmount[]; direct: number }>();

    doc.setColumns([
      { label: strings.doc.colCode, widthMm: 22, align: 'left' },
      { label: strings.doc.colUnit, widthMm: 10, align: 'left' },
      { label: strings.doc.colDescription, widthMm: 62, align: 'left' },
      { label: strings.doc.resLabour, widthMm: 18, align: 'right' },
      { label: strings.doc.resMachinery, widthMm: 18, align: 'right' },
      { label: strings.doc.resMaterials, widthMm: 18, align: 'right' },
      { label: strings.doc.resOther, widthMm: 20, align: 'right' },
      { label: strings.doc.colPrice, widthMm: 22, align: 'right' }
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
      doc.push(textEl(cols[0].x + 0.6, doc.y + 3.4, truncateText(item.code, cols[0].w - 1.0, 2.1, true), 2.1, PALETTE.accent, { bold: true }));
      doc.push(textEl(cols[1].x + 0.4, doc.y + 3.4, truncateText(concept?.unit ?? '', cols[1].w - 0.8, 2.1), 2.1, PALETTE.inkMuted));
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
      doc.push(rightTextEl(cols[7].x + cols[7].w - 0.6, doc.y + 3.4, totalLabel, 2.15, PALETTE.ink, { bold: true }));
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
      { label: strings.doc.colCode, widthMm: 24, align: 'left' },
      { label: strings.doc.colUnit, widthMm: 12, align: 'left' },
      { label: strings.doc.colDescription, widthMm: 86, align: 'left' },
      { label: strings.doc.colYield, widthMm: 22, align: 'right' },
      { label: strings.doc.colPrice, widthMm: 22, align: 'right' },
      { label: strings.doc.colAmount, widthMm: 24, align: 'right' }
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
      doc.push(textEl(cols[0].x + 0.8, doc.y + 3.6, truncateText(item.code, cols[0].w - 1.2, 2.2, true), 2.2, PALETTE.accent, { bold: true }));
      doc.push(textEl(cols[1].x + 0.6, doc.y + 3.6, truncateText(unit, cols[1].w - 1.0, 2.2), 2.2, PALETTE.inkMuted));
      summaryLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.6 + li * 3.2, line, 2.3, PALETTE.ink, { bold: true }));
      });
      doc.push(
        rightTextEl(
          cols[5].x + cols[5].w - 0.8,
          doc.y + 3.6,
          isPercent ? fmt.rate(item.quantity) : fmt.price(finalPrice),
          2.3,
          PALETTE.ink,
          { bold: true }
        )
      );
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
        doc.push(textEl(cols[0].x + 1.8, doc.y + 3.0, truncateText(resConcept?.code ?? bl.line.code, cols[0].w - 2.2, 2.0), 2.0, PALETTE.inkMuted));
        doc.push(textEl(cols[1].x + 0.6, doc.y + 3.0, truncateText(resConcept?.unit ?? (bl.percent ? '%' : ''), cols[1].w - 1.0, 2.0), 2.0, PALETTE.inkMuted));
        resLines.forEach((line, li) => {
          doc.push(textEl(cols[2].x + 1.2, doc.y + 3.0 + li * 2.9, line, 2.05, PALETTE.ink));
        });
        const qtyStr = bl.percent ? fmt.rate(bl.quantity) : fmt.num(bl.quantity, yieldDec);
        doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.0, qtyStr, 2.0, PALETTE.ink));
        doc.push(rightTextEl(cols[4].x + cols[4].w - 0.8, doc.y + 3.0, fmt.money(bl.price, bdDec), 2.0, PALETTE.ink));
        doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + 3.0, fmt.money(bl.amount, bdDec), 2.0, PALETTE.ink));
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
        doc.push(lineEl(cols[3].x, doc.y + 0.2, cols[5].x + cols[5].w, doc.y + 0.2, PALETTE.border, 0.16));
        for (const fr of footRows) {
          doc.push(rightTextEl(cols[4].x + cols[4].w - 0.8, doc.y + 3.0, fr.label, 2.05, PALETTE.ink, { bold: fr.bold }));
          doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + 3.0, fr.value, 2.05, PALETTE.ink, { bold: fr.bold }));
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
        { label: strings.doc.colCode, widthMm: 24, align: 'left' },
        { label: strings.doc.colUnit, widthMm: 12, align: 'left' },
        { label: strings.doc.colDescription, widthMm: 82, align: 'left' },
        { label: strings.doc.colQuantity, widthMm: 24, align: 'right' },
        { label: strings.doc.colPrice, widthMm: 22, align: 'right' },
        { label: strings.doc.colAmount, widthMm: 26, align: 'right' }
      ],
      {
        enabled: true,
        renderCells: (baseY, cols, label) => [
          textEl(cols[2].x + 0.8, baseY, label, 2.2, PALETTE.ink, { bold: true, italic: true }),
          rightTextEl(cols[5].x + cols[5].w - 0.8, baseY, fmt.money(roundTo(runningDirect, budget.decimals.amount)), 2.2, PALETTE.ink, { bold: true })
        ]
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
      doc.push(textEl(cols[0].x + 0.8, doc.y + 3.3, truncateText(res.code, cols[0].w - 1.2, 2.1, true), 2.1, PALETTE.accent, { bold: true }));
      doc.push(textEl(cols[1].x + 0.6, doc.y + 3.3, truncateText(res.unit, cols[1].w - 1.0, 2.1), 2.1, PALETTE.inkMuted));
      descLines.forEach((line, li) => {
        doc.push(textEl(cols[2].x + 0.8, doc.y + 3.3 + li * 3.1, line, 2.2, PALETTE.ink));
      });
      if (!res.isPercent) {
        doc.push(rightTextEl(cols[3].x + cols[3].w - 0.8, doc.y + 3.3, fmt.num(res.totalQuantity, qtyDec), 2.15, PALETTE.ink));
        doc.push(rightTextEl(cols[4].x + cols[4].w - 0.8, doc.y + 3.3, fmt.money(res.unitPrice, budget.decimals.simplePrice), 2.15, PALETTE.ink));
      }
      doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + 3.3, fmt.money(res.totalAmount), 2.15, PALETTE.ink, { bold: true }));
      runningDirect += res.totalAmount;
      doc.advance(rowH);
    }

    if (doc.canContinue && resourcesSummary.resources.length > 0) {
      doc.disableCarry();
      if (doc.ensureSpace(10.0)) {
        doc.push(boxPoly(doc.pad, doc.y, doc.contentW, 5.8, PALETTE.totalBg, PALETTE.accent, 0.2));
        doc.push(textEl(cols[2].x + 0.8, doc.y + 4.0, strings.doc.resourcesTotal, 2.4, PALETTE.ink, { bold: true }));
        doc.push(rightTextEl(cols[5].x + cols[5].w - 0.8, doc.y + 4.0, fmt.money(resourcesSummary.totalDirectCost), 2.4, PALETTE.ink, { bold: true }));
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

  // --- 8. CERTIFICATION (PREVIOUS, PERIOD, TO DATE) ------------------------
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
      { label: strings.doc.colCode, widthMm: 20, align: 'left' },
      { label: strings.doc.colUnit, widthMm: 10, align: 'left' },
      { label: strings.doc.colDescription, widthMm: 52, align: 'left' },
      { label: strings.doc.colPrevQty, widthMm: 16, align: 'right' },
      { label: strings.doc.colPrevAmt, widthMm: 22, align: 'right' },
      { label: strings.doc.colPeriodQty, widthMm: 16, align: 'right' },
      { label: strings.doc.colPeriodAmt, widthMm: 22, align: 'right' },
      { label: strings.doc.colCumQty, widthMm: 16, align: 'right' },
      { label: strings.doc.colCumAmt, widthMm: 22, align: 'right' },
      { label: strings.doc.colPct, widthMm: 14, align: 'right' }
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
    doc.push(textEl(cols[0].x + 0.6, baseY, truncateText(row.code, cols[0].w - 1.0, 2.0, true), 2.0, PALETTE.accent, { bold: true }));
    doc.push(textEl(cols[1].x + 0.4, baseY, truncateText(row.unit, cols[1].w - 0.8, 2.0), 2.0, PALETTE.inkMuted));
    descLines.forEach((line, li) => {
      doc.push(textEl(cols[2].x + 0.6, baseY + li * 2.9, line, 2.05, PALETTE.ink));
    });
    doc.push(rightTextEl(cols[3].x + cols[3].w - 0.5, baseY, isPercent ? fmt.rate(row.previousQuantity) : fmt.num(row.previousQuantity), 1.95, PALETTE.inkMuted));
    doc.push(rightTextEl(cols[4].x + cols[4].w - 0.5, baseY, fmt.money(row.previousAmount), 1.95, PALETTE.ink));
    doc.push(rightTextEl(cols[5].x + cols[5].w - 0.5, baseY, isPercent ? fmt.rate(row.periodQuantity) : fmt.num(row.periodQuantity), 1.95, PALETTE.inkMuted));
    doc.push(rightTextEl(cols[6].x + cols[6].w - 0.5, baseY, fmt.money(row.periodAmount), 1.95, PALETTE.ink, { bold: row.periodAmount !== 0 }));
    doc.push(rightTextEl(cols[7].x + cols[7].w - 0.5, baseY, isPercent ? fmt.rate(row.cumulativeQuantity) : fmt.num(row.cumulativeQuantity), 1.95, PALETTE.inkMuted));
    doc.push(rightTextEl(cols[8].x + cols[8].w - 0.5, baseY, fmt.money(row.cumulativeAmount), 1.95, PALETTE.ink, { bold: true }));
    doc.push(rightTextEl(cols[9].x + cols[9].w - 0.5, baseY, fmt.pct(row.fraction), 1.95, row.fraction > 1 + 1e-9 ? PALETTE.warnInk : PALETTE.inkMuted));

    runPrev += row.previousAmount;
    runPeriod += row.periodAmount;
    runCum += row.cumulativeAmount;
    doc.advance(rowH);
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
      doc.push(boxPoly(doc.pad, doc.y, doc.contentW, rH, PALETTE.headerBg));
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
