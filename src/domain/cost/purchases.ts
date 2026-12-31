import { writeXlsxWorkbook, type XlsxCellInput } from '../spreadsheet/xlsxWriter';
import { directCosts } from './amounts';
import { extraOf, extraTable, type ExtraRow, type ExtraTables } from './budgetExtras';
import { collectBudgetResources, type AggregatedResource } from './budgetReport';
import { titleOf } from './budgetRows';
import { leavesOf } from './costLinks';
import type { BudgetChange } from './editBudget';
import { costOf } from './itemCosts';
import { roundTo } from './measurement';
import type { PriceRequest, PurchaseLine, Quote, Supplier } from './purchaseData';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget, type BudgetItem } from './types';

type WithExtras = Pick<Budget, 'extras'>;

/** The tables of what is bought, with the first letter of their keys. */
const PREFIX = { suppliers: 's', requests: 'q', contracts: 'c', deliveries: 'd', invoices: 'i', expenses: 'e' } as const;
export type PurchaseTable = keyof typeof PREFIX;

const numberIn = (key: string): number => Number(key.slice(1)) || 0;

/** In the order in which they were made. */
export const papersOf = <T extends PurchaseTable>(budget: WithExtras, table: T): Array<[key: string, paper: ExtraTables[T]]> =>
  Object.entries(extraTable(budget, table)).sort(([a], [b]) => numberIn(a) - numberIn(b) || (a < b ? -1 : 1));

export const nextKey = (budget: WithExtras, table: PurchaseTable): string =>
  `${PREFIX[table]}${papersOf(budget, table).reduce((max, [key]) => Math.max(max, numberIn(key)), 0) + 1}`;

/** The one after the highest of those that are only a number. */
export const nextNumber = (numbers: readonly string[]): string =>
  String(numbers.reduce((max, n) => (/^\d+$/.test(n.trim()) && Number.isSafeInteger(Number(n)) ? Math.max(max, Number(n)) : max), 0) + 1);

/** `named`: ids that other papers name, though their line is gone: a new one would be taken for it. */
export const nextLineId = (lines: readonly Pick<PurchaseLine, 'id'>[], named: readonly string[] = []): string =>
  `l${[...lines.map((l) => l.id), ...named].reduce((max, id) => Math.max(max, numberIn(id)), 0) + 1}`;

/** The lines of this paper that others name. */
export function lineIdsNamed(budget: WithExtras, table: PurchaseTable, key: string): string[] {
  if (table === 'contracts') {
    return [...papersOf(budget, 'deliveries'), ...papersOf(budget, 'invoices')].flatMap(([, p]) => (p.contract === key ? p.lines.flatMap((l) => l.of ?? []) : []));
  }
  if (table !== 'requests') return [];
  return papersOf(budget, 'contracts').flatMap(([, c]) => c.lines.flatMap((l) => (l.from?.[0] === key ? [l.from[1]] : [])));
}

/** Papers that name this one: while there are any it cannot go, or they would speak of nothing, or of another one. */
export function namedBy(budget: WithExtras, table: PurchaseTable, key: string): number {
  const contracts = papersOf(budget, 'contracts');
  const deliveries = papersOf(budget, 'deliveries');
  const invoices = papersOf(budget, 'invoices');
  if (table === 'suppliers') {
    return papersOf(budget, 'requests').filter(([, r]) => r.quotes.some((q) => q.supplier === key)).length + [...contracts, ...deliveries, ...invoices].filter(([, p]) => p.supplier === key).length;
  }
  if (table === 'contracts') return [...deliveries, ...invoices].filter(([, p]) => p.contract === key).length;
  if (table === 'deliveries') return invoices.filter(([, i]) => i.deliveries.includes(key)).length;
  if (table === 'requests') return contracts.filter(([, c]) => c.lines.some((l) => l.from?.[0] === key)).length;
  return 0;
}

export const supplierName = (budget: WithExtras, key: string | null): string => (key === null ? '' : (extraOf(budget, 'suppliers', key)?.name ?? ''));

export const spoken = (text: string): string => text.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
export const taxIdIn = (text: string): string => text.replace(/[\s.-]/g, '').toUpperCase();

/** Another one with the same tax number or, when one of them has none, the same name: it would be paid twice. */
export function sameSupplier(budget: WithExtras, supplier: Pick<Supplier, 'name' | 'taxId'>, but?: string): string | null {
  const id = taxIdIn(supplier.taxId);
  const found = papersOf(budget, 'suppliers').find(([key, other]) => {
    if (key === but) return false;
    const theirs = taxIdIn(other.taxId);
    return id && theirs ? id === theirs : spoken(supplier.name) !== '' && spoken(other.name) === spoken(supplier.name);
  });
  return found?.[0] ?? null;
}

// --- Lines -----------------------------------------------------------------------

export const workLine = (budget: Budget, item: BudgetItem, id: string): PurchaseLine => ({
  id, kind: 'work', ref: item.id, code: item.code, unit: conceptOf(budget, item.concept)?.unit ?? '', summary: titleOf(budget, item.concept), quantity: item.quantity
});
export const materialLine = ({ code, unit, summary, totalQuantity }: AggregatedResource, id: string): PurchaseLine => ({ id, kind: 'material', ref: code, code, unit, summary, quantity: totalQuantity });
export const otherLine = (id: string): PurchaseLine => ({ id, kind: 'other', ref: null, code: '', unit: 'ud', summary: '', quantity: 1 });

const leaves = new WeakMap<BudgetItem, ReadonlyMap<string, BudgetItem>>();
/** An item by its name: a contract may have as many lines as the budget. */
export function workOf({ root }: Pick<Budget, 'root'>, id: string): BudgetItem | undefined {
  let known = leaves.get(root);
  if (!known) leaves.set(root, (known = new Map(leavesOf(root).map((item) => [item.id, item]))));
  return known.get(id);
}

const resources = new WeakMap<BudgetItem, { of: Pick<Budget, 'concepts' | 'decimals'>; all: AggregatedResource[] }>();
/** All that the breakdowns of the budget need, by code, once for each budget. */
export function resourcesOf({ budget, amounts }: Pick<ReadBudget, 'budget' | 'amounts'>): AggregatedResource[] {
  const { root, concepts, decimals } = budget;
  const known = resources.get(root);
  if (known?.of.concepts === concepts && known.of.decimals === decimals) return known.all;
  const all = collectBudgetResources(budget, amounts).resources.filter((r) => !r.isPercent);
  resources.set(root, { of: { concepts, decimals }, all });
  return all;
}

/** What a line is worth. */
export const lineAmount = ({ decimals }: Pick<Budget, 'decimals'>, quantity: number, price: number): number => roundTo(quantity * price, decimals.amount);
export const sumOf = ({ decimals }: Pick<Budget, 'decimals'>, amounts: readonly number[]): number => roundTo(amounts.reduce((sum, a) => sum + a, 0), decimals.amount);

/** What the budget says that one unit costs: `cost` when somebody has written it, and otherwise its price. */
export interface Expected {
  price: number;
  from: 'cost' | 'budget';
}
export function expectedOf({ budget, amounts }: Pick<ReadBudget, 'budget' | 'amounts'>, line: Pick<PurchaseLine, 'kind' | 'ref' | 'unit'>): Expected | null {
  if (line.ref === null) return null;
  if (line.kind === 'material') {
    const concept = conceptOf(budget, line.ref);
    if (!concept || !isSameUnit(concept.unit, line.unit)) return null;
    const made = concept.breakdown.length > 0 ? directCosts(budget)(line.ref) : null;
    const price = made ? roundTo(made, budget.decimals.auxiliaryPrice) : roundTo(concept.prices[0] ?? 0, budget.decimals.simplePrice);
    return price ? { price, from: 'budget' } : null;
  }
  const item = workOf(budget, line.ref);
  if (!item || !isSameUnit(conceptOf(budget, item.concept)?.unit ?? '', line.unit)) return null;
  const cost = costOf(budget, item);
  return cost === undefined ? { price: amounts.items.get(item.id)?.price ?? 0, from: 'budget' } : { price: cost, from: 'cost' };
}

/** `M2`, `m²` and `m2.` are the same: a price of one is a price of the other. */
const unitIn = (unit: string): string => unit.trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\.$/, '');
export const isSameUnit = (a: string, b: string): boolean => unitIn(a) === unitIn(b);

// --- Price requests ----------------------------------------------------------------

export interface QuoteTotal {
  /** Of the lines that it has a price for. */
  total: number;
  /** Lines without a price. */
  missing: number;
  /** Lines at nothing: it may be included in another one, or forgotten. */
  zeros: number;
  /** Among those with a price for every line, from the cheapest. */
  rank: number | null;
  /** Less what the budget says of the same lines. Null when it says nothing of one of them. */
  difference: number | null;
  /** It was only good until a day that has gone. */
  expired: boolean;
}
export interface RequestComparison {
  expected: ReadonlyMap<string, Expected>;
  /** Suppliers with the lowest price of each line, when more than one has it. */
  lowest: ReadonlyMap<string, readonly string[]>;
  /** In the order of `quotes`. */
  quotes: readonly QuoteTotal[];
  /** What is chosen, and how many lines have nothing chosen. */
  chosen: { total: number; left: number };
  /** Each line from whoever is cheapest. */
  best: { total: number; missing: number };
}

/** The price that is taken of a line, and whose. */
export function chosenPrice(request: PriceRequest, id: string): { supplier: string; price: number } | null {
  const supplier = Object.hasOwn(request.chosen, id) ? request.chosen[id] : null;
  const quote = supplier === null ? undefined : request.quotes.find((q) => q.supplier === supplier);
  return quote && Object.hasOwn(quote.prices, id) ? { supplier: quote.supplier, price: quote.prices[id] } : null;
}

export function compareQuotes(read: Pick<ReadBudget, 'budget' | 'amounts'>, request: PriceRequest, today: string): RequestComparison {
  const { budget } = read;
  const expected = new Map<string, Expected>();
  const lowest = new Map<string, string[]>();
  const best: number[] = [];
  for (const line of request.lines) {
    const known = expectedOf(read, line);
    if (known) expected.set(line.id, known);
    const given = request.quotes.flatMap((q) => (Object.hasOwn(q.prices, line.id) ? [{ supplier: q.supplier, price: q.prices[line.id] }] : []));
    if (given.length === 0) continue;
    // Nothing is no price to win with, unless nobody asks for more.
    const real = given.some((g) => g.price > 0) ? given.filter((g) => g.price > 0) : given;
    const min = Math.min(...real.map((g) => g.price));
    if (given.length > 1) lowest.set(line.id, real.filter((g) => g.price === min).map((g) => g.supplier));
    best.push(lineAmount(budget, line.quantity, min));
  }
  const totals = request.quotes.map((quote) => {
    const priced = request.lines.filter((l) => Object.hasOwn(quote.prices, l.id));
    const total = sumOf(budget, priced.map((l) => lineAmount(budget, l.quantity, quote.prices[l.id])));
    const known = priced.length > 0 && priced.every((l) => expected.has(l.id));
    return {
      total,
      missing: request.lines.length - priced.length,
      zeros: priced.filter((l) => quote.prices[l.id] === 0).length,
      difference: known ? sumOf(budget, [total, ...priced.map((l) => -lineAmount(budget, l.quantity, expected.get(l.id)!.price))]) : null,
      expired: quote.until !== '' && quote.until < today
    };
  });
  const whole = totals.filter((q) => q.missing === 0 && request.lines.length > 0).map((q) => q.total);
  const taken = request.lines.flatMap((l) => {
    const from = chosenPrice(request, l.id);
    return from ? [lineAmount(budget, l.quantity, from.price)] : [];
  });
  return {
    expected,
    lowest,
    quotes: totals.map((q) => ({ ...q, rank: q.missing === 0 && whole.length > 0 ? 1 + whole.filter((t) => t < q.total).length : null })),
    chosen: { total: sumOf(budget, taken), left: request.lines.length - taken.length },
    best: { total: sumOf(budget, best), missing: request.lines.length - best.length }
  };
}

/** Without some of its lines, or with other ones: the prices and the choices of what is gone go too. */
export function withLines(request: PriceRequest, lines: readonly PurchaseLine[]): PriceRequest {
  const ids = new Set(lines.map((l) => l.id));
  const kept = <T>(of: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(of).filter(([id]) => ids.has(id)));
  return { ...request, lines, quotes: request.quotes.map((q) => ({ ...q, prices: kept(q.prices) })), chosen: kept(request.chosen) };
}

export const newQuote = (supplier: string): Quote => ({ supplier, date: '', until: '', note: '', prices: {} });

/** Null takes the prices of that supplier away, with what was chosen of them. */
export function withQuote(request: PriceRequest, supplier: string, quote: Quote | null): PriceRequest {
  const quotes = request.quotes.flatMap((q) => (q.supplier !== supplier ? [q] : quote ? [quote] : []));
  const chosen = Object.fromEntries(Object.entries(request.chosen).filter(([id, by]) => by !== supplier || (quote && Object.hasOwn(quote.prices, id))));
  return { ...request, quotes, chosen };
}

/** All the lines that this supplier has a price for. The rest stay as they are. */
export function choosingAll(request: PriceRequest, supplier: string): PriceRequest {
  const quote = request.quotes.find((q) => q.supplier === supplier);
  return quote ? { ...request, chosen: { ...request.chosen, ...Object.fromEntries(Object.keys(quote.prices).map((id) => [id, supplier])) } } : request;
}

/** Each line from whoever asks for less. The first of two that ask for the same. */
export function choosingLowest(request: PriceRequest, { lowest }: RequestComparison): PriceRequest {
  const chosen: Record<string, string> = {};
  for (const { id } of request.lines) {
    const by = lowest.get(id)?.[0] ?? request.quotes.find((q) => Object.hasOwn(q.prices, id))?.supplier;
    if (by !== undefined) chosen[id] = by;
  }
  return { ...request, chosen };
}

export interface CostsOfRequest {
  change: BudgetChange;
  /** Concepts that get another cost. */
  count: number;
  /** Chosen lines that are no work of the budget, or are measured there in something else. */
  left: number;
  /** Works that are twice in the request, with two prices. */
  twice: number;
}

/** The chosen prices as what those works cost (`itemCosts.ts`). Null when there is nothing to write. */
export function costsOfRequest({ budget, amounts }: Pick<ReadBudget, 'budget' | 'amounts'>, request: PriceRequest): CostsOfRequest | null {
  const found = new Map<string, Set<number>>();
  let left = 0;
  for (const line of request.lines) {
    const from = chosenPrice(request, line.id);
    if (!from) continue;
    const item = line.kind === 'work' && line.ref !== null ? workOf(budget, line.ref) : undefined;
    if (!item || amounts.percentItems.has(item.id) || !isSameUnit(conceptOf(budget, item.concept)?.unit ?? '', line.unit)) left++;
    else found.set(item.concept, (found.get(item.concept) ?? new Set()).add(roundTo(from.price, budget.decimals.itemPrice)));
  }
  const rows = [...found].flatMap(([key, prices]): ExtraRow[] => {
    const [price] = prices;
    return prices.size === 1 && extraOf(budget, 'costs', key) !== price ? [['costs', key, price]] : [];
  });
  const twice = [...found.values()].filter((prices) => prices.size > 1).length;
  return rows.length > 0 ? { change: { do: 'extras', rows }, count: rows.length, left, twice } : null;
}

export interface RequestSheetLabels {
  sheet: string;
  code: string;
  summary: string;
  text: string;
  unit: string;
  quantity: string;
  price: string;
  amount: string;
  total: string;
}

/** What is sent to a supplier: the lines with their full text, and the prices to fill in. Nothing of what is expected. */
export function requestSheet(budget: Budget, request: PriceRequest, labels: RequestSheetLabels): Promise<Uint8Array> {
  const decimals = Math.abs(budget.decimals.amount);
  const rows = request.lines.map((line, i): XlsxCellInput[] => {
    const key = line.ref === null ? undefined : line.kind === 'work' ? workOf(budget, line.ref)?.concept : line.ref;
    const text = key === undefined ? '' : (conceptOf(budget, key)?.text ?? '');
    return [line.code, line.summary, { value: text, style: 'wrap' }, line.unit, { value: line.quantity, style: 'quantity' }, { value: null, style: 'price' }, { value: 0, formula: `ROUND(E${i + 2}*F${i + 2},${decimals})`, style: 'money' }];
  });
  if (rows.length > 0) rows.push(['', { value: labels.total, style: 'total' }, '', '', '', '', { value: 0, formula: `SUM(G2:G${rows.length + 1})`, style: 'totalMoney' }]);
  return writeXlsxWorkbook([{ name: labels.sheet.slice(0, 31), headers: [labels.code, labels.summary, labels.text, labels.unit, labels.quantity, labels.price, labels.amount], rows, colWidths: [14, 40, 60, 8, 12, 12, 14], freezeRow: 1 }]);
}
