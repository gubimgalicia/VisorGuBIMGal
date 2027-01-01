import { isValidIsoDate, type ScheduleStep } from '../schedule4d/types';
import { amountsOfQuantities, budgetAmounts, type BudgetAmounts, type ItemAmount } from './amounts';
import { parseBc3, type Bc3Warning } from './bc3Read';
import { writeBc3, type Bc3WriteWarning } from './bc3Write';
import type { Bc3Charset } from './charset';
import { leavesOf } from './costLinks';
import type { DatedCostSample } from './costSchedule';
import type { CostAllocation } from './costTasks';
import { roundTo } from './measurement';
import { put, type IdChange } from './budgetPatch';
import { certifiedQuantity as certified, cleanLines, readLines, writtenLines, type CertifiedLines } from './certifiedLines';
import { directFor } from './editBudget';
import { conceptOf, type Budget, type BudgetItem, type BudgetRates, type Concept } from './types';

/** Frozen snapshot captured when a certification is closed so later price/budget edits never alter it. */
export interface ClosedCertificationSnapshot {
  /** ISO timestamp or date when closed. */
  at: string;
  /** Frozen unit prices per `BudgetItem.id`. */
  prices: Record<string, number>;
  /** Frozen certified amounts per `BudgetItem.id`. */
  amounts: Record<string, number>;
  /** Frozen PEM, PEC, and grand total at closing time. */
  pem: number;
  pec: number;
  total: number;
  /** Frozen budget PEM at closing time. */
  budgetPem: number;
  /** Frozen `~K` rates at closing time. */
  rates: BudgetRates;
}

/** Materials on site ("acopios"): delivered on site and discounted as built in. */
export interface MaterialOnSite {
  id: string;
  code: string;
  description: string;
  unit: string;
  /** Optional linked `BudgetItem.id`. */
  itemId?: string;
  /** Cumulative quantity delivered on site. */
  deliveredQty: number;
  /** Cumulative quantity already built in / discounted. */
  usedQty: number;
  /** Unit price of stocked material. */
  unitPrice: number;
}

/** Cumulative ("a origen") certification recorded against a budget. */
export interface Certification {
  /** Sequence number (1, 2, 3...). */
  number: number;
  /** ISO YYYY-MM-DD certification date. */
  date: string;
  /** Cumulative certified quantity per `BudgetItem.id`. Missing items count as 0. */
  quantities: Record<string, number>;
  /** Of which lines of their measurement those quantities are, by `BudgetItem.id`. See `certifiedLines.ts`. */
  lines?: Record<string, CertifiedLines>;
  label?: string;
  /** When set, this certification is closed and immutable until explicitly reopened. */
  closed?: ClosedCertificationSnapshot;
  /** Cumulative materials on site ("acopios") recorded at this certification. */
  materialsOnSite?: MaterialOnSite[];
}

function cleanClosedSnapshot(raw: unknown): ClosedCertificationSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Partial<ClosedCertificationSnapshot>;
  if (
    typeof s.at !== 'string' ||
    typeof s.pem !== 'number' || !Number.isFinite(s.pem) ||
    typeof s.pec !== 'number' || !Number.isFinite(s.pec) ||
    typeof s.total !== 'number' || !Number.isFinite(s.total)
  ) {
    return undefined;
  }
  const cleanNumRecord = (obj: unknown): Record<string, number> => {
    if (!obj || typeof obj !== 'object') return {};
    return Object.fromEntries(
      Object.entries(obj as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)) as [string, number][]
    );
  };
  const r = (s.rates && typeof s.rates === 'object' ? s.rates : {}) as Partial<BudgetRates>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    at: s.at,
    prices: cleanNumRecord(s.prices),
    amounts: cleanNumRecord(s.amounts),
    pem: s.pem,
    pec: s.pec,
    total: s.total,
    budgetPem: typeof s.budgetPem === 'number' && Number.isFinite(s.budgetPem) ? s.budgetPem : 0,
    rates: {
      indirect: num(r.indirect),
      overhead: num(r.overhead),
      profit: num(r.profit),
      discount: num(r.discount),
      vat: num(r.vat)
    }
  };
}

function cleanMaterialsOnSite(raw: unknown): MaterialOnSite[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: MaterialOnSite[] = [];
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i] as Partial<MaterialOnSite> | null;
    if (!m || typeof m !== 'object') continue;
    const deliveredQty = typeof m.deliveredQty === 'number' && Number.isFinite(m.deliveredQty) ? Math.max(0, m.deliveredQty) : 0;
    const usedQty = typeof m.usedQty === 'number' && Number.isFinite(m.usedQty) ? Math.max(0, m.usedQty) : 0;
    const unitPrice = typeof m.unitPrice === 'number' && Number.isFinite(m.unitPrice) ? m.unitPrice : 0;
    out.push({
      id: typeof m.id === 'string' && m.id ? m.id : `acopio-${i + 1}`,
      code: typeof m.code === 'string' ? m.code : '',
      description: typeof m.description === 'string' ? m.description : '',
      unit: typeof m.unit === 'string' ? m.unit : 'u',
      ...(typeof m.itemId === 'string' && m.itemId ? { itemId: m.itemId } : {}),
      deliveredQty,
      usedQty,
      unitPrice
    });
  }
  return out.length > 0 ? out : undefined;
}

/** Certifications as the session kept them: what is not one is left out, and the rest stays. */
export function cleanCertifications(raw: unknown): Certification[] {
  if (!Array.isArray(raw)) return [];
  const found = raw.flatMap((c: Partial<Certification> | null) => {
    if (!c || typeof c !== 'object' || !isValidIsoDate(c.date)) return [];
    if (typeof c.number !== 'number' || !Number.isInteger(c.number) || c.number < 1) return [];
    const quantities = Object.fromEntries(Object.entries(c.quantities ?? {}).filter(([, q]) => typeof q === 'number' && Number.isFinite(q)));
    const lines = cleanLines(c.lines, quantities);
    const closed = cleanClosedSnapshot(c.closed);
    const materialsOnSite = cleanMaterialsOnSite(c.materialsOnSite);
    return [
      {
        number: c.number,
        date: c.date,
        quantities,
        ...(lines ? { lines } : {}),
        ...(typeof c.label === 'string' ? { label: c.label } : {}),
        ...(closed ? { closed } : {}),
        ...(materialsOnSite ? { materialsOnSite } : {})
      }
    ];
  });
  // In order and with one of each number, as everything else expects them.
  return found.sort((a, b) => a.number - b.number).filter((c, i) => c.number !== found[i - 1]?.number);
}

/** True when the certification is closed and frozen. */
export function isCertificationClosed(cert: Pick<Certification, 'closed'> | null | undefined): boolean {
  return Boolean(cert?.closed);
}

/** Net stocked balance of materials on site ("acopios") for one certification. */
export function acopiosBalance(
  materials: readonly MaterialOnSite[] | undefined,
  decimals = 2
): number {
  if (!materials || materials.length === 0) return 0;
  let sum = 0;
  for (const m of materials) {
    const remaining = Math.max(0, m.deliveredQty - m.usedQty);
    sum += roundTo(remaining * m.unitPrice, decimals);
  }
  return roundTo(sum, decimals);
}

/** Closes a certification, freezing its exact unit prices, per-item amounts, and totals. */
export function closeCertification(
  budget: Budget,
  amounts: BudgetAmounts,
  cert: Certification,
  closedAt = new Date().toISOString()
): Certification {
  if (cert.closed) return cert;
  const now = certifiedAmounts(budget, amounts, cert.quantities);
  const prices: Record<string, number> = {};
  const itemAmounts: Record<string, number> = {};
  for (const leaf of leavesOf(budget.root)) {
    const entry = now.get(leaf.id);
    if (!entry) continue;
    prices[leaf.id] = entry.price;
    if (entry.amount !== 0 || Object.hasOwn(cert.quantities, leaf.id)) {
      itemAmounts[leaf.id] = entry.amount;
    }
  }
  const pem = now.get(budget.root.id)!.amount;
  const { pec, total } = applyRates(pem, budget);
  return {
    ...cert,
    closed: {
      at: closedAt,
      prices,
      amounts: itemAmounts,
      pem,
      pec,
      total,
      budgetPem: amounts.pem,
      rates: { ...budget.rates }
    }
  };
}

/** Only the LAST (highest-numbered) closed certification can be reopened. */
export function canReopenCertification(
  certifications: readonly Certification[],
  number: number
): boolean {
  let lastClosed: number | null = null;
  for (const c of certifications) {
    if (c.closed && (lastClosed === null || c.number > lastClosed)) lastClosed = c.number;
  }
  return lastClosed !== null && lastClosed === number;
}

export type CertificationRefusal =
  /** There is one with that number. */
  | 'taken'
  /** What is closed is not changed: only the last one can be opened again. */
  | 'closed'
  /** One before it is open, and could still change what this one has of its own. */
  | 'earlierOpen'
  /** It would go before a closed one. */
  | 'beforeClosed';

const lastClosedOf = (list: readonly Certification[]): number => Math.max(0, ...list.filter((c) => c.closed).map((c) => c.number));

/**
 * Why `next` cannot be in the place of number `was`, or be added. A closed certification says how much is new
 * since the one before, so everything before it is closed too: that is what these rules keep.
 */
export function certificationRefusal(list: readonly Certification[], next: Certification, was: number | null): CertificationRefusal | null {
  const now = was === null ? undefined : list.find((c) => c.number === was);
  if (now?.closed) {
    const reopened =
      !next.closed && canReopenCertification(list, now.number) &&
      next.number === now.number && next.date === now.date && next.quantities === now.quantities;
    if (!reopened) return 'closed';
  }
  const others = list.filter((c) => c.number !== was);
  if (others.some((c) => c.number === next.number)) return 'taken';
  if (next.number < lastClosedOf(others)) return 'beforeClosed';
  if (next.closed && others.some((c) => !c.closed && c.number < next.number)) return 'earlierOpen';
  return null;
}

/** An open one with a closed one after it stays, for the same reason. */
export function canRemoveCertification(list: readonly Certification[], number: number): boolean {
  return !list.find((c) => c.number === number)?.closed && number >= lastClosedOf(list);
}

// --- Items that are gone -----------------------------------------------------

/**
 * Goes before the name of an item that is no longer in the budget, in the closed certifications that have it.
 * No item can be called so (see `encodeId`): another one with its code will not take what was certified.
 */
const GONE = '%-';
/** The name that an item had, when it is one that is gone. */
export const originalId = (id: string): string => {
  let name = id;
  while (name.startsWith(GONE)) name = name.slice(GONE.length);
  return name;
};
export const isGoneItem = (id: string): boolean => id.startsWith(GONE);

/** The code of an item, out of its name. */
function codeIn(id: string): string {
  const last = originalId(id).split('/').at(-1)!.replace(/#\d+$/, '');
  return last.replace(/%([0-9a-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** What a new certification starts from: they are cumulative, but what is gone has nothing to go on with. */
export function nextQuantities(quantities: Record<string, number>): Record<string, number> {
  return withoutGone(quantities);
}
const withoutGone = <T>(values: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(values).filter(([id]) => !isGoneItem(id)));

/** The same with the lines that they are of. */
export function nextCertified({ quantities, lines }: Pick<Certification, 'quantities' | 'lines'>): Pick<Certification, 'quantities' | 'lines'> {
  const left = lines && withoutGone(lines);
  return { quantities: nextQuantities(quantities), ...(left && Object.keys(left).length > 0 ? { lines: left } : {}) };
}

/**
 * A closed certification after its items change their names. Only the names change: not one figure does.
 * `gone`: takes note of what was certified of the items that go away. `back`: those that come back.
 */
export function renamedClosed(
  cert: Certification,
  { moved }: IdChange,
  gone: Record<string, number>,
  back?: Record<string, number>
): Certification {
  const { closed, quantities } = cert;
  if (!closed) return cert;
  const ids = new Set([...Object.keys(quantities), ...Object.keys(closed.amounts), ...Object.keys(closed.prices)]);
  // The last one that went away with that name is the first to come back.
  const returning = new Map<string, string>();
  for (const id of ids) {
    if (!isGoneItem(id)) continue;
    const name = originalId(id);
    if (back && Object.hasOwn(back, name) && id.length > (returning.get(name)?.length ?? 0)) returning.set(name, id);
  }
  const names = new Map<string, string | null>();
  const used = new Set([...ids].filter((id) => isGoneItem(id) && returning.get(originalId(id)) !== id));
  for (const [name, id] of returning) names.set(id, name);
  for (const id of ids) {
    if (isGoneItem(id) || !moved.has(id)) continue;
    const now = moved.get(id)!;
    if (now !== null) {
      names.set(id, now);
      continue;
    }
    const counts = Object.hasOwn(quantities, id) || (Object.hasOwn(closed.amounts, id) && closed.amounts[id] !== 0);
    let mark: string | null = null;
    if (counts) {
      gone[id] = Object.hasOwn(quantities, id) ? quantities[id] : 0;
      mark = GONE + id;
      while (used.has(mark)) mark = GONE + mark;
      used.add(mark);
    }
    names.set(id, mark);
  }
  if (names.size === 0) return cert;
  const renamed = <T>(values: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(values).flatMap(([id, value]) => {
        const name = names.has(id) ? names.get(id)! : id;
        return name === null ? [] : [[name, value] as const];
      })
    );
  return { ...cert, quantities: renamed(quantities), ...(cert.lines ? { lines: renamed(cert.lines) } : {}), closed: { ...closed, prices: renamed(closed.prices), amounts: renamed(closed.amounts) } };
}

/** Reopens the last closed certification, or returns null when it is not eligible. */
export function reopenCertification(
  certifications: readonly Certification[],
  number: number
): Certification | null {
  if (!canReopenCertification(certifications, number)) return null;
  const target = certifications.find((c) => c.number === number);
  if (!target?.closed) return null;
  const { closed: _, ...open } = target;
  return open;
}

export interface CertificationItemRow {
  itemId: string;
  /** Key in `Budget.concepts`. Empty when the item is gone. */
  concept: string;
  /** No longer in the budget: only a closed certification knows of it. It is after all the others. */
  gone?: boolean;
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
  /** True when evaluated from the frozen closing snapshot. */
  closed: boolean;
  /** Those of the budget or, in what is closed, those of that day. */
  rates: { previous: BudgetRates; cumulative: BudgetRates };
  /** Cumulative and period materials-on-site ("acopios") net stock balance. */
  acopiosPrevious: number;
  acopiosCumulative: number;
  acopiosPeriod: number;
  /** Clamped `[0, 1]` certified fraction per `BudgetItem.id`, ready for 3D certification coloring. */
  fractionByItemId: Map<string, number>;
}

export interface ProposeCertificationOptions {
  number: number;
  date: string;
  previous?: Certification | null;
  /** When true (default), never propose less than the previous cumulative certification. */
  preservePrevious?: boolean;
  /** What is written now. The plan says nothing of the part of an item that has no task, so it never lowers it. */
  current?: Record<string, number>;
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

export type Bc3CertificationLimit = 'closedStatus' | 'materialsOnSite' | 'contradictoryTag';

export interface ExportedCertification {
  bytes: Uint8Array;
  filename: string;
  warnings: Bc3WriteWarning[];
  /** Data present in the certification that the FIEBDC-3 format cannot natively represent. */
  bc3Limitations: Bc3CertificationLimit[];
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

/**
 * Converts a date of FIEBDC-3 (or ISO) into ISO `YYYY-MM-DD`, or null when invalid. The format allows
 * `DDMMYYYY`, `DDMMYY`, `MMYY` and `YY`; without a day, it is the last one of that month or year.
 */
export function bc3DateToIso(raw: string | undefined): string | null {
  const clean = (raw ?? '').trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean) && isValidIsoDate(clean)) return clean;
  if (!/^\d{1,8}$/.test(clean)) return null;
  // An odd number of digits lost the zero at the start.
  const digits = clean.length % 2 ? `0${clean}` : clean;
  const long = digits.length === 8;
  const yy = Number(digits.slice(long ? -4 : -2));
  const year = String(long ? yy : yy >= 80 ? 1900 + yy : 2000 + yy).padStart(4, '0');
  const rest = digits.slice(0, long ? -4 : -2);
  const month = rest.slice(-2) || '00';
  const day = rest.length === 4 ? rest.slice(0, 2) : '00';
  if (month === '00') return day === '00' ? `${year}-12-31` : null;
  if (day !== '00') return isValidIsoDate(`${year}-${month}-${day}`) ? `${year}-${month}-${day}` : null;
  if (Number(month) > 12) return null;
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return `${year}-${month}-${last}`;
}

function ownQty(map: Record<string, number> | undefined, id: string): number {
  if (!map || !Object.hasOwn(map, id)) return 0;
  const v = map[id];
  return Number.isFinite(v) ? v : 0;
}

type Quantities = Certification['quantities'];

/** The last ones worked out: a change in one certification leaves the others as they were. */
const recent: Array<{ quantities: Quantities | undefined; amounts: BudgetAmounts; items: Map<string, ItemAmount> }> = [];
const MAX_RECENT = 4;

/** What each item amounts to with what is certified of it. */
function certifiedAmounts(budget: Budget, amounts: BudgetAmounts, quantities: Quantities | undefined): Map<string, ItemAmount> {
  const at = recent.findIndex((r) => r.quantities === quantities && r.amounts === amounts);
  const found = at < 0 ? undefined : recent.splice(at, 1)[0];
  const entry = found ?? {
    quantities,
    amounts,
    items: amountsOfQuantities(budget, amounts, (item) =>
      certified(ownQty(quantities, item.id), item, budget.decimals.quantity)
    )
  };
  recent.push(entry);
  if (recent.length > MAX_RECENT) recent.shift();
  return entry.items;
}

const certifiedPems = new WeakMap<Quantities, { amounts: BudgetAmounts; pem: number }>();

/** Only the total, for the charts and the notices. Respects frozen PEM when closed. */
export function certifiedPem(
  budget: Budget,
  amounts: BudgetAmounts,
  cert: Pick<Certification, 'quantities' | 'closed'>
): number {
  if (cert.closed) return cert.closed.pem;
  const { quantities } = cert;
  const known = certifiedPems.get(quantities);
  if (known?.amounts === amounts) return known.pem;
  const pem = certifiedAmounts(budget, amounts, quantities).get(budget.root.id)!.amount;
  certifiedPems.set(quantities, { amounts, pem });
  return pem;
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

  // In what is closed, the quantity that the item has now means nothing.
  const quantityIn = (of: Certification | null | undefined) => (item: BudgetItem) =>
    of?.closed ? ownQty(of.quantities, item.id) : certified(ownQty(of?.quantities, item.id), item, qtyDec);
  const frozen = (of: Certification | null | undefined, id: string) => ownQty(of?.closed?.amounts, id);
  const now = cert.closed ? null : certifiedAmounts(budget, amounts, cert.quantities);
  const before = previous?.closed ? null : certifiedAmounts(budget, amounts, previous?.quantities);
  const previousPem = previous?.closed ? previous.closed.pem : before!.get(budget.root.id)!.amount;
  const cumulativePem = cert.closed ? cert.closed.pem : now!.get(budget.root.id)!.amount;

  interface Frame {
    item: BudgetItem;
    chapterCode: string;
    chapterName: string;
  }
  const known = new Set<string>();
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

    known.add(item.id);
    const previousAmount = previous?.closed ? frozen(previous, item.id) : before!.get(item.id)!.amount;
    const unitPrice = cert.closed
      ? (Object.hasOwn(cert.closed.prices, item.id) ? cert.closed.prices[item.id] : (itemAmt?.price ?? 0))
      : now!.get(item.id)!.price;
    const cumulativeAmount = cert.closed ? frozen(cert, item.id) : now!.get(item.id)!.amount;
    const periodAmount = roundTo(cumulativeAmount - previousAmount, amtDec);

    const [part, whole] = amounts.percentItems.has(item.id)
      ? [cumulativeAmount, budgetAmount]
      : [cumulativeQuantity, item.quantity];
    const rawFraction = whole !== 0 ? part / whole : 0;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(rawFraction) ? rawFraction : 0));
    fractionByItemId.set(item.id, clamped);

    rows.push({
      itemId: item.id,
      concept: item.concept,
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

  // What was closed of items that are no longer there is still part of its total.
  for (const id of new Set([previous, cert].flatMap((c) => Object.keys(c?.closed?.amounts ?? {})))) {
    if (known.has(id)) continue;
    const quantities = [previous, cert].map((c) => (c?.closed ? ownQty(c.quantities, id) : 0));
    const [previousAmount, cumulativeAmount] = [frozen(previous, id), frozen(cert, id)];
    if (quantities.every((q) => q === 0) && previousAmount === 0 && cumulativeAmount === 0) continue;
    const code = codeIn(id);
    rows.push({
      itemId: id,
      concept: '',
      gone: true,
      code,
      chapterCode: '',
      chapterName: '',
      summary: code,
      unit: '',
      unitPrice: ownQty((cert.closed ?? previous?.closed)?.prices, id),
      budgetQuantity: 0,
      budgetAmount: 0,
      previousQuantity: quantities[0],
      previousAmount,
      cumulativeQuantity: quantities[1],
      cumulativeAmount,
      periodQuantity: roundTo(quantities[1] - quantities[0], qtyDec),
      periodAmount: roundTo(cumulativeAmount - previousAmount, amtDec),
      fraction: 0
    });
  }

  const periodPem = roundTo(cumulativePem - previousPem, amtDec);
  const cumRates = cert.closed
    ? { pec: cert.closed.pec, total: cert.closed.total }
    : applyRates(cumulativePem, budget);
  const prevRates = previous?.closed
    ? { pec: previous.closed.pec, total: previous.closed.total }
    : applyRates(previousPem, budget);
  const periodPec = roundTo(cumRates.pec - prevRates.pec, amtDec);
  const periodTotal = roundTo(cumRates.total - prevRates.total, amtDec);
  const budgetPemRef = cert.closed && cert.closed.budgetPem > 0 ? cert.closed.budgetPem : amounts.pem;
  const overallFraction = budgetPemRef !== 0 ? cumulativePem / budgetPemRef : 0;
  const acopiosPrevious = acopiosBalance(previous?.materialsOnSite, amtDec);
  const acopiosCumulative = acopiosBalance(cert.materialsOnSite, amtDec);
  const acopiosPeriod = roundTo(acopiosCumulative - acopiosPrevious, amtDec);

  return {
    number: cert.number,
    date: cert.date,
    rows,
    budgetPem: budgetPemRef,
    previousPem,
    cumulativePem,
    periodPem,
    cumulativePec: cumRates.pec,
    cumulativeTotal: cumRates.total,
    periodPec,
    periodTotal,
    overallFraction,
    closed: Boolean(cert.closed),
    rates: {
      previous: previous?.closed?.rates ?? (previous ? budget.rates : (cert.closed?.rates ?? budget.rates)),
      cumulative: cert.closed?.rates ?? budget.rates
    },
    acopiosPrevious,
    acopiosCumulative,
    acopiosPeriod,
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
  const { number, date, previous, preservePrevious = true, percentItems, label, current } = options;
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
    let planned = 0;
    for (const link of links) {
      planned += link.share;
      progressFraction += link.share * (progressByStep.get(link.stepId) ?? 0);
    }
    const clamped = percentItems?.has(item.id) ? 1 : Math.max(0, Math.min(1, progressFraction));
    let qty = certified(item.quantity * clamped, item, qtyDec);
    // Deductions have negative quantities, and what has the other sign is an old mistake.
    const keep = (known: number) => {
      if (known * item.quantity > 0 && Math.abs(known) > Math.abs(qty)) qty = certified(known, item, qtyDec);
    };
    if (preservePrevious) keep(prevQty);
    if (planned < 1 - 1e-9 && !percentItems?.has(item.id)) keep(ownQty(current, item.id));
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
 * quantities onto `referenceBudget` leaf items (see `matchCertification`).
 */
export function importCertificationBc3(
  bytes: Uint8Array,
  referenceBudget: Budget,
  charset?: Bc3Charset
): ImportedCertification {
  const { budget, warnings } = parseBc3(bytes, charset);
  return { ...matchCertification(budget, referenceBudget), warnings };
}

/** Path of the chapter and code, without the number of its brothers with the same one. */
const placeOf = (id: string): string => id.replace(/#\d+$/, '');

/**
 * The certification in a budget already read, for example in the worker. Items are known by their place or,
 * when the file has other chapters, by a code that only one has: then what the file splits is added up.
 */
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

  const leaves = leavesOf(imported.root);
  const countPlaces = (items: readonly BudgetItem[]) => {
    const counts = new Map<string, number>();
    for (const { id } of items) counts.set(placeOf(id), (counts.get(placeOf(id)) ?? 0) + 1);
    return counts;
  };
  const here = countPlaces(leaves);
  const there = countPlaces(refLeaves);
  const sums = new Map<BudgetItem, number>();
  /** The items of the file that each one comes from. */
  const sources = new Map<BudgetItem, BudgetItem[]>();
  const add = (target: BudgetItem, item: BudgetItem) => {
    sums.set(target, (sums.get(target) ?? 0) + item.quantity);
    sources.set(target, [...(sources.get(target) ?? []), item]);
  };
  const exact = new Set<BudgetItem>();
  const unmatchedItems: string[] = [];
  const rest: BudgetItem[] = [];
  for (const item of leaves) {
    const place = placeOf(item.id);
    const brothers = there.get(place) ?? 0;
    // Of several brothers with one code, the file must have them all: otherwise nobody knows which are missing.
    if (brothers > 1 && here.get(place) !== brothers) {
      if (item.quantity !== 0) unmatchedItems.push(item.id);
      continue;
    }
    const target = refById.get(brothers === 1 ? place : item.id);
    if (!target) rest.push(item);
    else {
      add(target, item);
      exact.add(target);
    }
  }
  for (const item of rest) {
    if (item.quantity === 0) continue;
    const byCode = refByCode.get(item.code) ?? [];
    if (byCode.length !== 1 || exact.has(byCode[0])) unmatchedItems.push(item.id || item.code);
    else add(byCode[0], item);
  }
  const quantities: Record<string, number> = {};
  const lines: Record<string, CertifiedLines> = {};
  for (const [target, sum] of sums) {
    const quantity = certified(sum, target, referenceBudget.decimals.quantity);
    if (quantity === 0) continue;
    quantities[target.id] = quantity;
    const written = sources.get(target)!;
    // Whole, it needs none: they are all.
    const found = quantity !== target.quantity && written.length === 1 ? readLines(referenceBudget, target, written[0].lines, quantity) : null;
    if (found) lines[target.id] = found;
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
      ...(Object.keys(lines).length > 0 ? { lines } : {}),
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
  const { closed } = cert;
  const certAmounts = certifiedAmounts(budget, amounts, cert.quantities);

  const byLines = (item: BudgetItem, quantity: number) => writtenLines(budget, item, cert, quantity, cert.label || `Certificacion ${cert.number}`);
  const cloneTree = (item: BudgetItem): BudgetItem => {
    if (item.chapter) {
      return {
        ...item,
        children: item.children.map(cloneTree)
      };
    }
    // A percentage of nothing: written with its quantity, another program would take its price for one unit.
    const ofNothing = amounts.percentItems.has(item.id) && certAmounts.get(item.id)?.amount === 0;
    const certQty = ofNothing ? 0 : certified(ownQty(cert.quantities, item.id), item, qtyDec);
    // Keep original measurement lines + GUIDs when the item is certified at 100%;
    // omit lines at 0; emit a single cumulative line for partial certifications so ~M agrees with ~D.
    const fullMatch = certQty === item.quantity;
    let lines = item.lines;
    let factor = item.factor;
    if (certQty === 0) {
      lines = [];
      factor = undefined;
    } else if (!fullMatch && byLines(item, certQty)) {
      lines = byLines(item, certQty)!;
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
      factor,
      // What was measured before the factor is of the whole item.
      measured: factor === undefined ? undefined : item.measured,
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
    ...(cert.closed ? { rates: { ...cert.closed.rates } } : {}),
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

  if (closed) pricedAsClosed(certBudget, amounts, cert, closed);
  const closedPems = closed ? amountsOfQuantities(certBudget, budgetAmounts(certBudget, amounts.basis), (item) => item.quantity) : null;

  const updateChapterPrices = (item: BudgetItem) => {
    if (!item.chapter) return;
    const amt = (closedPems ?? certAmounts).get(item.id)?.amount ?? 0;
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

  const bc3Limitations: Bc3CertificationLimit[] = [];
  if (cert.closed) bc3Limitations.push('closedStatus');
  if (cert.materialsOnSite && cert.materialsOnSite.length > 0) bc3Limitations.push('materialsOnSite');
  if (Object.values(budget.concepts).some((c) => Boolean(c.contradictory))) {
    bc3Limitations.push('contradictoryTag');
  }

  return {
    bytes: written.bytes,
    filename,
    warnings: written.warnings,
    bc3Limitations,
    bc3Budget: certBudget
  };
}

/**
 * Leaves in a budget to be written the prices of the day that a certification was closed, and the items that
 * have gone since then: what is read back adds up to what was closed.
 */
function pricedAsClosed(budget: Budget, amounts: BudgetAmounts, cert: Certification, closed: ClosedCertificationSnapshot): void {
  const { basis } = amounts;
  const priced = (concept: Concept, price: number): Concept => ({
    ...concept,
    prices: [directFor(price, budget, basis, 6)],
    breakdown: []
  });
  const seen = new Set<string>();
  for (const item of leavesOf(budget.root)) {
    seen.add(item.id);
    const concept = conceptOf(budget, item.concept);
    if (!concept || amounts.percentItems.has(item.id) || !Object.hasOwn(closed.prices, item.id)) continue;
    if (ownQty(cert.quantities, item.id) === 0 || closed.prices[item.id] === amounts.items.get(item.id)?.price) continue;
    put(budget.concepts, item.concept, priced(concept, closed.prices[item.id]));
  }
  for (const [id, amount] of Object.entries(closed.amounts)) {
    if (seen.has(id) || amount === 0) continue;
    const quantity = ownQty(cert.quantities, id);
    const price = ownQty(closed.prices, id);
    const base = codeIn(id).replace(/[%&]/g, '_') || 'X';
    let code = base;
    for (let n = 2; Object.hasOwn(budget.concepts, code); n++) code = `${base.slice(0, 19 - String(n).length)}-${n}`;
    // Of a percentage only its amount can be written: what it was a part of may be gone too.
    const whole = roundTo(quantity * price, budget.decimals.amount) !== amount;
    const concept: Concept = { code, unit: '', summary: code, prices: [], breakdown: [] };
    put(budget.concepts, code, priced(concept, whole ? amount : price));
    budget.root.children.push({ id: code, concept: code, code, chapter: false, children: [], quantity: whole ? 1 : quantity, lines: [] });
  }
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
      amount: certifiedPem(budget, amounts, c)
    }));
}
