import { isValidIsoDate, type ScheduleStep } from '../schedule4d/types';
import { amountsOfQuantities, budgetAmounts, type BudgetAmounts } from './amounts';
import { parseBc3, type Bc3Warning } from './bc3Read';
import { writeBc3, type Bc3WriteWarning } from './bc3Write';
import type { Bc3Charset } from './charset';
import { leavesOf } from './costLinks';
import type { DatedCostSample } from './costSchedule';
import type { CostAllocation } from './costTasks';
import { roundTo } from './measurement';
import { conceptOf, type Budget, type BudgetItem } from './types';

/** Cumulative ("a origen") certification recorded against a budget. */
export interface Certification {
  /** Sequence number (1, 2, 3...). */
  number: number;
  /** ISO YYYY-MM-DD certification date. */
  date: string;
  /** Cumulative certified quantity per `BudgetItem.id`. Missing items count as 0. */
  quantities: Record<string, number>;
  label?: string;
}

/** Certifications as the session kept them: what is not one is left out, and the rest stays. */
export function cleanCertifications(raw: unknown): Certification[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: Partial<Certification> | null) => {
    if (!c || typeof c !== 'object' || !isValidIsoDate(c.date)) return [];
    if (typeof c.number !== 'number' || !Number.isInteger(c.number) || c.number < 1) return [];
    const quantities = Object.entries(c.quantities ?? {}).filter(([, q]) => typeof q === 'number' && Number.isFinite(q));
    return [
      {
        number: c.number,
        date: c.date,
        quantities: Object.fromEntries(quantities),
        ...(typeof c.label === 'string' ? { label: c.label } : {})
      }
    ];
  });
}

export interface CertificationItemRow {
  itemId: string;
  code: string;
  chapterCode: string;
  chapterName: string;
  summary: string;
  unit: string;
  unitPrice: number;
  budgetQuantity: number;
  budgetAmount: number;
  previousQuantity: number;
  previousAmount: number;
  cumulativeQuantity: number;
  cumulativeAmount: number;
  periodQuantity: number;
  periodAmount: number;
  /** Certified ratio of the quantity or, in a percentage of other items, of the amount. */
  fraction: number;
}

export interface CertificationSummary {
  number: number;
  date: string;
  rows: CertificationItemRow[];
  budgetPem: number;
  previousPem: number;
  cumulativePem: number;
  periodPem: number;
  cumulativePec: number;
  cumulativeTotal: number;
  periodPec: number;
  periodTotal: number;
  overallFraction: number;
  /** Clamped `[0, 1]` certified fraction per `BudgetItem.id`, ready for 3D certification coloring. */
  fractionByItemId: Map<string, number>;
}

export interface ProposeCertificationOptions {
  number: number;
  date: string;
  previous?: Certification | null;
  /** When true (default), never propose less than the previous cumulative certification. */
  preservePrevious?: boolean;
  /** Percentages of other items. They follow those, so they go whole: a part of them would count twice. */
  percentItems?: ReadonlySet<string>;
  label?: string;
}

export interface ImportedCertification {
  certification: Certification;
  warnings: Bc3Warning[];
  /** Item codes/ids in the imported BC3 with non-zero quantity that were not found in the reference budget. */
  unmatchedItems: string[];
  /** True when the BC3 `~V` header explicitly declared type 3 (certification). */
  isType3: boolean;
}

export interface ExportedCertification {
  bytes: Uint8Array;
  filename: string;
  warnings: Bc3WriteWarning[];
  bc3Budget: Budget;
}

/** Standard FIEBDC-3/2024 certification filename: `<presupuesto>#certificacionNNN.bc3`. */
export function certificationFilename(budgetName: string, number: number): string {
  const clean = budgetName
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/#certificacion\d+$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  const stem = clean || 'presupuesto';
  const seq = String(Math.max(1, Math.trunc(number))).padStart(3, '0');
  return `${stem}#certificacion${seq}.bc3`;
}

/** Converts ISO `YYYY-MM-DD` to FIEBDC-3 `DDMMYYYY`. */
export function isoToBc3Date(iso: string): string {
  if (!isValidIsoDate(iso)) return '';
  return `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;
}

/** Converts FIEBDC-3 `DDMMYYYY` or `DDMMYY` (or ISO) into ISO `YYYY-MM-DD`, or null when invalid. */
export function bc3DateToIso(raw: string | undefined): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean) && isValidIsoDate(clean)) return clean;
  if (/^\d{8}$/.test(clean)) {
    const iso = `${clean.slice(4, 8)}-${clean.slice(2, 4)}-${clean.slice(0, 2)}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  if (/^\d{6}$/.test(clean)) {
    const yy = Number(clean.slice(4, 6));
    const yyyy = yy >= 70 ? 1900 + yy : 2000 + yy;
    const iso = `${yyyy}-${clean.slice(2, 4)}-${clean.slice(0, 2)}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  return null;
}

function ownQty(map: Record<string, number> | undefined, id: string): number {
  if (!map || !Object.hasOwn(map, id)) return 0;
  const v = map[id];
  return Number.isFinite(v) ? v : 0;
}

/**
 * A certified quantity with the decimals of the budget. All of an item is its own quantity, which may have
 * more decimals: rounding it would certify a little more, or less, than there is.
 */
function certified(quantity: number, item: BudgetItem, decimals: number): number {
  const half = 0.5 * 10 ** -Math.abs(decimals) * (1 + 1e-6);
  return Math.abs(quantity - item.quantity) <= half && quantity !== 0 ? item.quantity : roundTo(quantity, decimals);
}

function applyRates(
  pem: number,
  budget: Pick<Budget, 'rates' | 'decimals'>
): { pec: number; total: number } {
  const d = budget.decimals.amount;
  const { overhead, profit, discount, vat } = budget.rates;
  const part = (amount: number, pct: number) => roundTo((amount * pct) / 100, d);
  const pec = roundTo(pem + part(pem, overhead) + part(pem, profit), d);
  const net = roundTo(pec - part(pec, discount), d);
  const total = roundTo(net + part(net, vat), d);
  return { pec, total };
}

/**
 * Evaluates a cumulative ("a origen") certification against a reference budget and an optional
 * previous certification, computing per-item and total PEM, PEC, and VAT amounts.
 */
export function evaluateCertification(
  budget: Budget,
  amounts: BudgetAmounts,
  cert: Certification,
  previous?: Certification | null
): CertificationSummary {
  const qtyDec = budget.decimals.quantity;
  const amtDec = budget.decimals.amount;
  const rows: CertificationItemRow[] = [];
  const fractionByItemId = new Map<string, number>();

  const quantityIn = (of: Certification | null | undefined) => (item: BudgetItem) =>
    certified(ownQty(of?.quantities, item.id), item, qtyDec);
  const now = amountsOfQuantities(budget, amounts, quantityIn(cert));
  const before = amountsOfQuantities(budget, amounts, quantityIn(previous));
  const previousPem = before.get(budget.root.id)!.amount;
  const cumulativePem = now.get(budget.root.id)!.amount;

  interface Frame {
    item: BudgetItem;
    chapterCode: string;
    chapterName: string;
  }
  const rootConcept = conceptOf(budget, budget.root.concept);
  const stack: Frame[] = [
    {
      item: budget.root,
      chapterCode: budget.root.code,
      chapterName: rootConcept?.summary ?? budget.root.code
    }
  ];

  while (stack.length > 0) {
    const { item, chapterCode, chapterName } = stack.pop()!;
    if (item.chapter) {
      const own = conceptOf(budget, item.concept);
      const nextCode = item === budget.root ? chapterCode : item.code;
      const nextName = item === budget.root ? chapterName : (own?.summary || item.code);
      for (let i = item.children.length - 1; i >= 0; i--) {
        stack.push({ item: item.children[i], chapterCode: nextCode, chapterName: nextName });
      }
      continue;
    }

    const concept = conceptOf(budget, item.concept);
    const itemAmt = amounts.items.get(item.id);
    const budgetAmount = itemAmt?.amount ?? 0;

    const previousQuantity = quantityIn(previous)(item);
    const cumulativeQuantity = quantityIn(cert)(item);
    const periodQuantity = roundTo(cumulativeQuantity - previousQuantity, qtyDec);

    const previousAmount = before.get(item.id)!.amount;
    const { price: unitPrice, amount: cumulativeAmount } = now.get(item.id)!;
    const periodAmount = roundTo(cumulativeAmount - previousAmount, amtDec);

    const [part, whole] = amounts.percentItems.has(item.id)
      ? [cumulativeAmount, budgetAmount]
      : [cumulativeQuantity, item.quantity];
    const rawFraction = whole !== 0 ? part / whole : 0;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(rawFraction) ? rawFraction : 0));
    fractionByItemId.set(item.id, clamped);

    rows.push({
      itemId: item.id,
      code: item.code,
      chapterCode,
      chapterName,
      summary: concept?.summary || item.code,
      unit: concept?.unit ?? '',
      unitPrice,
      budgetQuantity: item.quantity,
      budgetAmount,
      previousQuantity,
      previousAmount,
      cumulativeQuantity,
      cumulativeAmount,
      periodQuantity,
      periodAmount,
      fraction: Number.isFinite(rawFraction) ? rawFraction : 0
    });
  }

  const periodPem = roundTo(cumulativePem - previousPem, amtDec);
  const cumRates = applyRates(cumulativePem, budget);
  const prevRates = applyRates(previousPem, budget);
  const periodPec = roundTo(cumRates.pec - prevRates.pec, amtDec);
  const periodTotal = roundTo(cumRates.total - prevRates.total, amtDec);
  const overallFraction = amounts.pem !== 0 ? cumulativePem / amounts.pem : 0;

  return {
    number: cert.number,
    date: cert.date,
    rows,
    budgetPem: amounts.pem,
    previousPem,
    cumulativePem,
    periodPem,
    cumulativePec: cumRates.pec,
    cumulativeTotal: cumRates.total,
    periodPec,
    periodTotal,
    overallFraction,
    fractionByItemId
  };
}

function stepProgressFraction(step: Pick<ScheduleStep, 'percent_complete' | 'actual_finish'>): number {
  if (typeof step.percent_complete === 'number' && Number.isFinite(step.percent_complete)) {
    return Math.max(0, Math.min(1, step.percent_complete / 100));
  }
  return step.actual_finish ? 1 : 0;
}

/**
 * Proposes a cumulative ("a origen") certification from 4D task progress (`percent_complete` /
 * `actual_finish`) weighted by each task's `CostAllocation` share of each budget item.
 */
export function proposeCertificationFromProgress(
  budget: Budget,
  allocation: CostAllocation,
  steps: readonly Pick<ScheduleStep, 'id' | 'percent_complete' | 'actual_finish'>[],
  options: ProposeCertificationOptions
): Certification {
  const { number, date, previous, preservePrevious = true, percentItems, label } = options;
  const qtyDec = budget.decimals.quantity;
  const progressByStep = new Map<string, number>();
  for (const step of steps) {
    progressByStep.set(step.id, stepProgressFraction(step));
  }

  const quantities: Record<string, number> = {};
  for (const item of leavesOf(budget.root)) {
    const prevQty = ownQty(previous?.quantities, item.id);
    const links = allocation.byItem.get(item.id) ?? [];
    let progressFraction = 0;
    for (const link of links) {
      progressFraction += link.share * (progressByStep.get(link.stepId) ?? 0);
    }
    const clamped = percentItems?.has(item.id) ? 1 : Math.max(0, Math.min(1, progressFraction));
    let qty = certified(item.quantity * clamped, item, qtyDec);
    // Deductions have negative quantities.
    if (preservePrevious && Math.abs(prevQty) > Math.abs(qty)) qty = certified(prevQty, item, qtyDec);
    if (qty !== 0) quantities[item.id] = qty;
  }

  return {
    number,
    date,
    quantities,
    ...(label ? { label } : {})
  };
}

/**
 * Imports a FIEBDC-3 certification (`.bc3`, ideally `~V` type 3) and matches its certified
 * quantities onto `referenceBudget` leaf items (by `BudgetItem.id`, falling back to unique code).
 */
export function importCertificationBc3(
  bytes: Uint8Array,
  referenceBudget: Budget,
  charset?: Bc3Charset
): ImportedCertification {
  const { budget, warnings } = parseBc3(bytes, charset);
  return { ...matchCertification(budget, referenceBudget), warnings };
}

/** The certification in a budget already read, for example in the worker. */
export function matchCertification(
  imported: Budget,
  referenceBudget: Budget
): Omit<ImportedCertification, 'warnings'> {

  const refLeaves = leavesOf(referenceBudget.root);
  const refById = new Map<string, BudgetItem>(refLeaves.map((item) => [item.id, item]));
  const refByCode = new Map<string, BudgetItem[]>();
  for (const item of refLeaves) {
    const list = refByCode.get(item.code);
    if (list) list.push(item);
    else refByCode.set(item.code, [item]);
  }

  const quantities: Record<string, number> = {};
  const unmatchedItems: string[] = [];

  for (const item of leavesOf(imported.root)) {
    let target = refById.get(item.id);
    if (!target) {
      const byCode = refByCode.get(item.code);
      if (byCode && byCode.length === 1) target = byCode[0];
    }
    if (!target) {
      if (item.quantity !== 0) unmatchedItems.push(item.id || item.code);
      continue;
    }
    if (item.quantity !== 0) {
      quantities[target.id] = certified(item.quantity, target, referenceBudget.decimals.quantity);
    }
  }

  const certNumber = imported.certification?.number && imported.certification.number > 0
    ? imported.certification.number
    : 1;
  const isoDate =
    bc3DateToIso(imported.certification?.date) ??
    bc3DateToIso(imported.header.date) ??
    new Date().toISOString().slice(0, 10);

  return {
    certification: {
      number: certNumber,
      date: isoDate,
      quantities,
      ...(imported.header.comment ? { label: imported.header.comment } : {})
    },
    unmatchedItems,
    isType3: imported.kind === 'certification'
  };
}

/**
 * Exports a cumulative ("a origen") certification as a FIEBDC-3 type 3 `.bc3` file
 * (`<presupuesto>#certificacionNNN.bc3`), preserving all concepts, prices, breakdowns,
 * `~K` rates/decimals, `~I` BIM files, and uninterpreted `rawRecords`.
 */
export function exportCertificationBc3(
  budget: Budget,
  amounts: BudgetAmounts,
  cert: Certification,
  options?: { charset?: Bc3Charset; budgetName?: string }
): ExportedCertification {
  const qtyDec = budget.decimals.quantity;
  const bc3Date = isoToBc3Date(cert.date);

  const cloneTree = (item: BudgetItem): BudgetItem => {
    if (item.chapter) {
      return {
        ...item,
        children: item.children.map(cloneTree)
      };
    }
    const certQty = certified(ownQty(cert.quantities, item.id), item, qtyDec);
    // Keep original measurement lines + GUIDs when the item is certified at 100%;
    // omit lines at 0; emit a single cumulative line for partial certifications so ~M agrees with ~D.
    const fullMatch = certQty === item.quantity;
    let lines = item.lines;
    let factor = item.factor;
    if (certQty === 0) {
      lines = [];
      factor = undefined;
    } else if (!fullMatch) {
      const guids = [...new Set(item.lines.flatMap((l) => l.guids))];
      lines = [
        {
          kind: 'normal',
          comment: cert.label || `Certificacion ${cert.number}`,
          guids: guids.length === 1 ? guids : [],
          dims: [1, certQty, null, null]
        }
      ];
      factor = undefined;
    }
    return {
      ...item,
      quantity: certQty,
      ...(factor !== undefined ? { factor } : { factor: undefined }),
      lines
    };
  };

  const clonedConcepts: Budget['concepts'] = {};
  for (const key of Object.keys(budget.concepts)) {
    const c = conceptOf(budget, key)!;
    clonedConcepts[key] = {
      ...c,
      prices: [...c.prices],
      breakdown: c.breakdown.map((b) => ({
        ...b,
        ...(b.percentCodes ? { percentCodes: [...b.percentCodes] } : {})
      }))
    };
  }

  const certBudget: Budget = {
    ...budget,
    kind: 'certification',
    header: {
      ...budget.header,
      date: bc3Date || budget.header.date,
      comment: cert.label ?? budget.header.comment
    },
    certification: {
      number: Math.max(1, Math.trunc(cert.number)),
      date: bc3Date
    },
    root: cloneTree(budget.root),
    concepts: clonedConcepts,
    bimFiles: [...budget.bimFiles],
    rawRecords: [...budget.rawRecords]
  };

  // Recompute chapter and root totals using the same price basis as the reference budget.
  const certAmounts = budgetAmounts(certBudget, amounts.basis);
  const updateChapterPrices = (item: BudgetItem) => {
    if (!item.chapter) return;
    const amt = certAmounts.items.get(item.id)?.amount ?? 0;
    const c = conceptOf(certBudget, item.concept);
    if (c) c.prices = [amt];
    for (const child of item.children) updateChapterPrices(child);
  };
  updateChapterPrices(certBudget.root);

  const written = writeBc3(certBudget, { charset: options?.charset ?? 'ANSI' });
  const filename = certificationFilename(
    options?.budgetName ?? budget.header.title ?? budget.root.code,
    cert.number
  );

  return {
    bytes: written.bytes,
    filename,
    warnings: written.warnings,
    bc3Budget: certBudget
  };
}

/** Converts cumulative certifications into sorted `DatedCostSample[]` for B8's `costCurve` overlay. */
export function certificationCurveSamples(
  budget: Budget,
  amounts: BudgetAmounts,
  certifications: readonly Certification[]
): DatedCostSample[] {
  return [...certifications]
    .filter((c) => isValidIsoDate(c.date))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number)
    .map((c) => ({
      date: c.date,
      amount: evaluateCertification(budget, amounts, c).cumulativePem
    }));
}
