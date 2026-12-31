import type { Followed } from './budgetExtras';
import { dateOf, idOf, isNumber, isRecord, textOf } from './orderData';

/**
 * What is bought for the work: who from, what they ask for it, and what is agreed with them. They are data of the budget
 * (`Budget.extras`), one table for each kind of paper. Each names the others by the key of their row.
 */
export interface Supplier {
  name: string;
  taxId: string;
  /** What they do or sell. */
  trade: string;
  contact: string;
  email: string;
  phone: string;
  note: string;
}

export type PurchaseKind = 'work' | 'material' | 'other';
/** Something that is bought: an item of the budget, something of its breakdowns, or anything else, such as transport. */
export interface PurchaseLine {
  /** Of its own in its paper. It stays when the others go. */
  id: string;
  kind: PurchaseKind;
  /** `BudgetItem.id` of a work, key in `Budget.concepts` of a material. Null when it is gone, and in the rest. */
  ref: string | null;
  /** As they were when it was written: it is what the other side has read. */
  code: string;
  unit: string;
  summary: string;
  quantity: number;
}

export interface Quote {
  supplier: string;
  date: string;
  /** Until when it is good. */
  until: string;
  note: string;
  /** Of one unit, by `PurchaseLine.id`. What is not here has no price, which is not a zero. */
  prices: Readonly<Record<string, number>>;
}

/** The same lines for several suppliers, and what each of them answers. */
export interface PriceRequest {
  number: string;
  title: string;
  date: string;
  /** Until when they can answer. */
  due: string;
  note: string;
  lines: readonly PurchaseLine[];
  /** One for each supplier that has been asked. */
  quotes: readonly Quote[];
  /** Whose price is taken, by `PurchaseLine.id`. */
  chosen: Readonly<Record<string, string>>;
}

/** A whole budget of a contractor may be one contract. */
export const MAX_PURCHASE_LINES = 20_000;
const MAX_QUOTES = 50;
const KINDS: readonly unknown[] = ['work', 'material', 'other'] satisfies PurchaseKind[];

export function cleanSupplier(raw: unknown): Supplier | null {
  if (!isRecord(raw) || typeof raw.name !== 'string') return null;
  return {
    name: raw.name,
    taxId: textOf(raw.taxId),
    trade: textOf(raw.trade),
    contact: textOf(raw.contact),
    email: textOf(raw.email),
    phone: textOf(raw.phone),
    note: textOf(raw.note)
  };
}

export function cleanPurchaseLine(raw: unknown): PurchaseLine | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '' || !KINDS.includes(raw.kind) || !isNumber(raw.quantity)) return null;
  return {
    id: raw.id,
    kind: raw.kind as PurchaseKind,
    ref: raw.kind === 'other' ? null : idOf(raw.ref),
    code: textOf(raw.code),
    unit: textOf(raw.unit),
    summary: textOf(raw.summary),
    quantity: raw.quantity
  };
}

/** All of them or null: with a line less it would be another paper. */
export function cleanPurchaseLines<L extends PurchaseLine>(raw: unknown, clean: (raw: unknown) => L | null): L[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_PURCHASE_LINES) return null;
  const lines: L[] = [];
  const ids = new Set<string>();
  for (const entry of raw) {
    const line = clean(entry);
    if (!line || ids.has(line.id)) return null;
    ids.add(line.id);
    lines.push(line);
  }
  return lines;
}

function cleanQuote(raw: unknown, ids: ReadonlySet<string>): Quote | null {
  if (!isRecord(raw) || typeof raw.supplier !== 'string' || !isRecord(raw.prices)) return null;
  const prices = Object.entries(raw.prices);
  if (!prices.every(([, price]) => isNumber(price))) return null;
  return {
    supplier: raw.supplier,
    date: dateOf(raw.date),
    until: dateOf(raw.until),
    note: textOf(raw.note),
    prices: Object.fromEntries(prices.filter(([id]) => ids.has(id))) as Record<string, number>
  };
}

export function cleanRequest(raw: unknown): PriceRequest | null {
  if (!isRecord(raw) || !Array.isArray(raw.quotes) || raw.quotes.length > MAX_QUOTES) return null;
  const lines = cleanPurchaseLines(raw.lines, cleanPurchaseLine);
  if (!lines) return null;
  const ids = new Set(lines.map((l) => l.id));
  const quotes: Quote[] = [];
  for (const entry of raw.quotes) {
    const quote = cleanQuote(entry, ids);
    if (!quote || quotes.some((q) => q.supplier === quote.supplier)) return null;
    quotes.push(quote);
  }
  // A choice of something without a price is none.
  const isPriced = (id: string, supplier: unknown) => quotes.some((q) => q.supplier === supplier && Object.hasOwn(q.prices, id));
  const chosen = Object.entries(isRecord(raw.chosen) ? raw.chosen : {}).filter(([id, supplier]) => isPriced(id, supplier));
  return {
    number: textOf(raw.number),
    title: textOf(raw.title),
    date: dateOf(raw.date),
    due: dateOf(raw.due),
    note: textOf(raw.note),
    lines,
    quotes,
    chosen: Object.fromEntries(chosen) as Record<string, string>
  };
}

/** The lines go after what they name. The paper stays, whatever goes away. */
export function followPurchase<P extends { lines: readonly PurchaseLine[] }>(paper: P, names: Followed): P {
  let changed = false;
  const lines = paper.lines.map((line) => {
    if (line.ref === null || line.kind === 'other') return line;
    const now = line.kind === 'work' ? names.item(line.ref) : names.concept(line.ref);
    if (now === line.ref) return line;
    changed = true;
    return { ...line, ref: now };
  });
  return changed ? { ...paper, lines } : paper;
}
