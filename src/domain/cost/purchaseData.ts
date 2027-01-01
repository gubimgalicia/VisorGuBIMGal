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
  /** The item or the chapter that pays for it, when it is no work of the budget. See `workResults.ts`. */
  to?: string;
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
    quantity: raw.quantity,
    ...(typeof raw.to === 'string' ? { to: raw.to } : {})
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
    const { to, ...rest } = line;
    const ref = line.ref === null || line.kind === 'other' ? line.ref : line.kind === 'work' ? names.item(line.ref) : names.concept(line.ref);
    const paidBy = to === undefined ? null : names.item(to);
    if (ref === line.ref && paidBy === (to ?? null)) return line;
    changed = true;
    return { ...rest, ref, ...(paidBy === null ? {} : { to: paidBy }) };
  });
  return changed ? { ...paper, lines } : paper;
}

// --- Contracts and orders --------------------------------------------------------

export const CONTRACT_STATUSES = ['draft', 'sent', 'signed', 'finished', 'cancelled'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export interface ContractLine extends PurchaseLine {
  price: number;
  /** The request and its line that the price comes from. */
  from?: readonly [request: string, line: string];
}

export interface Contract {
  /** An order is for things that are delivered; a contract, for work that is done. */
  kind: 'contract' | 'order';
  number: string;
  title: string;
  supplier: string | null;
  date: string;
  start: string;
  end: string;
  status: ContractStatus;
  /** Percentages: 21 is 21 %. */
  vat: number;
  /** Kept as a guarantee, out of what is owed before VAT. */
  retention: number;
  /** To pay, from the date of each invoice. */
  days: number;
  note: string;
  lines: readonly ContractLine[];
}

const isPercent = (raw: unknown): raw is number => isNumber(raw) && raw >= 0 && raw <= 100;

function cleanContractLine(raw: unknown): ContractLine | null {
  const line = cleanPurchaseLine(raw);
  if (!line || !isRecord(raw) || !isNumber(raw.price)) return null;
  const from = Array.isArray(raw.from) && raw.from.length === 2 && raw.from.every((f) => typeof f === 'string') ? (raw.from as [string, string]) : null;
  return { ...line, price: raw.price, ...(from ? { from } : {}) };
}

export function cleanContract(raw: unknown): Contract | null {
  if (!isRecord(raw) || (raw.kind !== 'contract' && raw.kind !== 'order') || !CONTRACT_STATUSES.includes(raw.status as ContractStatus)) return null;
  if (!isPercent(raw.vat) || !isPercent(raw.retention) || !Number.isInteger(raw.days) || (raw.days as number) < 0 || (raw.days as number) > 3650) return null;
  const lines = cleanPurchaseLines(raw.lines, cleanContractLine);
  return (
    lines && {
      kind: raw.kind,
      number: textOf(raw.number),
      title: textOf(raw.title),
      supplier: idOf(raw.supplier),
      date: dateOf(raw.date),
      start: dateOf(raw.start),
      end: dateOf(raw.end),
      status: raw.status as ContractStatus,
      vat: raw.vat,
      retention: raw.retention,
      days: raw.days as number,
      note: textOf(raw.note),
      lines
    }
  );
}

// --- Delivery notes and invoices ----------------------------------------------------

export interface DeliveryLine extends PurchaseLine {
  /** `ContractLine.id` of what was ordered. */
  of?: string;
}

/** What has come, as the note that came with it says. */
export interface Delivery {
  number: string;
  date: string;
  supplier: string | null;
  contract: string | null;
  note: string;
  lines: readonly DeliveryLine[];
}

export const INVOICE_STATUSES = ['pending', 'approved', 'paid', 'rejected'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export interface InvoiceLine extends DeliveryLine {
  price: number;
  /** Of one issued: it is the revision of the prices, and no work. See `priceRevision.ts`. */
  revision?: true;
}

export interface Invoice {
  /** Received from a supplier, or issued to the client. */
  kind: 'received' | 'issued';
  number: string;
  date: string;
  due: string;
  /** Of one received. */
  supplier: string | null;
  contract: string | null;
  /** Keys of the delivery notes that it charges. */
  deliveries: readonly string[];
  /** Of one issued: who pays it, and the number of the certification that it charges. */
  customer: string;
  taxId: string;
  certification: number | null;
  status: InvoiceStatus;
  /** When it was paid. */
  paid: string;
  /** The total with VAT that is written in the paper, to check it. */
  stated: number | null;
  vat: number;
  retention: number;
  /** When what is kept has to be given back, and when it was. See `cashFlow.ts`. */
  release?: string;
  released?: string;
  note: string;
  lines: readonly InvoiceLine[];
}

function cleanDeliveryLine(raw: unknown): DeliveryLine | null {
  const line = cleanPurchaseLine(raw);
  return line && isRecord(raw) && typeof raw.of === 'string' ? { ...line, of: raw.of } : line;
}

function cleanInvoiceLine(raw: unknown): InvoiceLine | null {
  const line = cleanDeliveryLine(raw);
  return line && isRecord(raw) && isNumber(raw.price) ? { ...line, price: raw.price, ...(raw.revision === true ? { revision: true as const } : {}) } : null;
}

export function cleanDelivery(raw: unknown): Delivery | null {
  const lines = isRecord(raw) ? cleanPurchaseLines(raw.lines, cleanDeliveryLine) : null;
  if (!lines || !isRecord(raw)) return null;
  return { number: textOf(raw.number), date: dateOf(raw.date), supplier: idOf(raw.supplier), contract: idOf(raw.contract), note: textOf(raw.note), lines };
}

export function cleanInvoice(raw: unknown): Invoice | null {
  if (!isRecord(raw) || (raw.kind !== 'received' && raw.kind !== 'issued') || !INVOICE_STATUSES.includes(raw.status as InvoiceStatus)) return null;
  if (!isPercent(raw.vat) || !isPercent(raw.retention) || (raw.stated !== null && !isNumber(raw.stated))) return null;
  if (raw.certification !== null && !(Number.isInteger(raw.certification) && (raw.certification as number) > 0)) return null;
  if (!Array.isArray(raw.deliveries) || !raw.deliveries.every((d) => typeof d === 'string')) return null;
  const lines = cleanPurchaseLines(raw.lines, cleanInvoiceLine);
  return (
    lines && {
      kind: raw.kind,
      number: textOf(raw.number),
      date: dateOf(raw.date),
      due: dateOf(raw.due),
      supplier: idOf(raw.supplier),
      contract: idOf(raw.contract),
      deliveries: [...new Set(raw.deliveries as string[])],
      customer: textOf(raw.customer),
      taxId: textOf(raw.taxId),
      certification: raw.certification as number | null,
      status: raw.status as InvoiceStatus,
      paid: dateOf(raw.paid),
      stated: raw.stated as number | null,
      vat: raw.vat,
      retention: raw.retention,
      ...(dateOf(raw.release) ? { release: dateOf(raw.release) } : {}),
      ...(dateOf(raw.released) ? { released: dateOf(raw.released) } : {}),
      note: textOf(raw.note),
      lines
    }
  );
}

// --- Costs without an invoice --------------------------------------------------------

export const EXPENSE_KINDS = ['labour', 'machinery', 'material', 'general'] as const;
export type ExpenseKind = (typeof EXPENSE_KINDS)[number];

/** What the work costs and nobody invoices: the own people and machines, what comes from the own store. */
export interface Expense {
  date: string;
  kind: ExpenseKind;
  summary: string;
  quantity: number;
  price: number;
  /** The item or the chapter that it is for. */
  to: string | null;
}

export function cleanExpense(raw: unknown): Expense | null {
  if (!isRecord(raw) || !EXPENSE_KINDS.includes(raw.kind as ExpenseKind) || !isNumber(raw.quantity) || !isNumber(raw.price)) return null;
  return { date: dateOf(raw.date), kind: raw.kind as ExpenseKind, summary: textOf(raw.summary), quantity: raw.quantity, price: raw.price, to: idOf(raw.to) };
}

/** The money has been spent, whatever it was for. */
export function followExpense(expense: Expense, names: Followed): Expense {
  const to = expense.to === null ? null : names.item(expense.to);
  return to === expense.to ? expense : { ...expense, to };
}

// --- When the money comes and goes -----------------------------------------------------

/** What nobody has agreed with anybody yet, to say when it will be paid. There is one of them, in the row `CASH`. */
export interface CashTerms {
  /** What there was before the first payment. */
  opening: number;
  /** Until the client pays, from the end of the month that is certified, and until the suppliers are paid. */
  clientDays: number;
  supplierDays: number;
  /** Percentages. What the client keeps, and the VAT of what is not contracted. */
  clientRetention: number;
  costVat: number;
  /** From the end of the work until what is kept is given back. */
  guarantee: number;
  /** When the work ends. Without it, the plan says. */
  end: string;
}
export const CASH = 'terms';

export function cleanCashTerms(raw: unknown): CashTerms | null {
  if (!isRecord(raw) || !isNumber(raw.opening) || !isPercent(raw.clientRetention) || !isPercent(raw.costVat)) return null;
  const isCount = (value: unknown, most: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= most;
  const { clientDays, supplierDays, guarantee } = raw;
  if (!isCount(clientDays, 3650) || !isCount(supplierDays, 3650) || !isCount(guarantee, 600)) return null;
  return { opening: raw.opening, clientDays, supplierDays, clientRetention: raw.clientRetention, costVat: raw.costVat, guarantee, end: dateOf(raw.end) };
}

// --- Accounts ----------------------------------------------------------------------------

/** Those that the entries need. The first two are the beginning of one for each supplier and each client. */
export const ACCOUNTS = ['supplier', 'client', 'work', 'material', 'other', 'sale', 'vatIn', 'vatOut', 'keptByUs', 'keptFromUs', 'bank'] as const;
export type AccountUse = (typeof ACCOUNTS)[number];
/** The chart of accounts of who keeps the books. There is one of them, in the row `BOOKS`. */
export interface AccountChart {
  /** How long the account of a supplier or of a client is. */
  digits: number;
  accounts: Readonly<Record<AccountUse, string>>;
  /** Those that somebody has written, by `partyKey`. See `accounting.ts`. */
  parties: Readonly<Record<string, string>>;
}
export const BOOKS = 'chart';
export const isAccount = (raw: unknown): raw is string => typeof raw === 'string' && /^\d{1,15}$/.test(raw);

export function cleanChart(raw: unknown): AccountChart | null {
  if (!isRecord(raw) || !isRecord(raw.accounts) || !isRecord(raw.parties)) return null;
  const { digits, accounts, parties } = raw;
  if (!Number.isInteger(digits) || (digits as number) < 3 || (digits as number) > 15) return null;
  if (!ACCOUNTS.every((use) => isAccount(accounts[use])) || !Object.values(parties).every(isAccount)) return null;
  return {
    digits: digits as number,
    accounts: Object.fromEntries(ACCOUNTS.map((use) => [use, accounts[use]])) as Record<AccountUse, string>,
    parties: Object.fromEntries(Object.entries(parties)) as Record<string, string>
  };
}
